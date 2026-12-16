import argparse
import concurrent.futures
import hmac
import json
import math
import os
import queue
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import bpy
from mathutils import Euler, Quaternion, Vector


MAX_REQUEST_BYTES = 1024 * 1024
RENDER_TIME_LIMIT_SECONDS = 11.0
SUPPORTED_MODEL_EXTENSIONS = {
    ".glb",
    ".gltf",
    ".fbx",
    ".obj",
    ".stl",
    ".ply",
    ".dae",
    ".abc",
    ".usd",
    ".usda",
    ".usdc",
    ".usdz",
    ".blend",
}
RENDER_QUEUE = queue.Queue()
STATUS_LOCK = threading.Lock()
CANCEL_RENDER = threading.Event()
ACTIVE_JOB_ID = None
RENDER_PROGRESS = {
    "jobId": None,
    "startedAt": 0.0,
    "blenderTimeSeconds": None,
    "remainingSeconds": None,
    "remainingRecordedAt": 0.0,
    "timeLimitSeconds": None,
    "sampleCurrent": 0,
    "sampleTotal": 0,
    "stage": "대기 중",
    "phase": "idle",
    "lastPercent": 0.0,
    "isAnimation": False,
    "completedFrames": 0,
    "totalFrames": 0,
    "currentFrame": 0,
    "currentFrameNumber": 0,
    "latestFramePath": None,
    "estimatedFrameSeconds": 0.0,
    "warmFrameSeconds": 0.0,
    "warmFrameCount": 0,
    "frameStartedAt": 0.0,
}
_TIME_RE = re.compile(r"\bTime:([0-9:.]+)")
_REMAINING_RE = re.compile(r"\bRemaining:([0-9:.]+)")
_SAMPLE_RE = re.compile(r"\bSample\s+(\d+)/(\d+)")
CACHED_MODELS = []
CACHED_MODEL_ANALYSIS = None


def parse_arguments():
    arguments = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--token", required=True)
    return parser.parse_args(arguments)


def json_response(handler, status, payload):
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def required_object(parent, name):
    value = parent.get(name) if isinstance(parent, dict) else None
    if not isinstance(value, dict):
        raise ValueError("%s must be an object." % name)
    return value


def finite_number(value, name, minimum=None, maximum=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("%s must be a finite number." % name)
    if minimum is not None and value < minimum:
        raise ValueError("%s must be at least %s." % (name, minimum))
    if maximum is not None and value > maximum:
        raise ValueError("%s must be at most %s." % (name, maximum))
    return float(value)


def validate_model_input(model_input, prefix="input"):
    if not isinstance(model_input, dict):
        raise ValueError("%s must be an object." % prefix)
    glb_path = model_input.get("glbPath")
    if not isinstance(glb_path, str) or not os.path.isabs(glb_path):
        raise ValueError("%s.glbPath must be an absolute path." % prefix)
    if os.path.splitext(glb_path)[1].lower() not in (".glb", ".blend"):
        raise ValueError("%s.glbPath must refer to a .glb or .blend file." % prefix)
    if not os.path.isfile(glb_path):
        raise ValueError("%s.glbPath does not exist." % prefix)
    for field in ("autoNormalize", "alignBottomToZero"):
        if not isinstance(model_input.get(field, True), bool):
            raise ValueError("%s.%s must be a boolean." % (prefix, field))
    finite_number(model_input.get("targetScaleMeters", 1.0), "%s.targetScaleMeters" % prefix, 0.01, 100.0)
    rotation = model_input.get("modelRotationDeg", [0.0, 0.0, 0.0])
    if not isinstance(rotation, list) or len(rotation) != 3:
        raise ValueError("%s.modelRotationDeg must be a 3-element array." % prefix)
    for component in rotation:
        finite_number(component, "%s.modelRotationDeg component" % prefix)
    position = model_input.get("modelPosition")
    if position is not None:
        if not isinstance(position, list) or len(position) != 3:
            raise ValueError("%s.modelPosition must be a 3-element array." % prefix)
        for component in position:
            finite_number(component, "%s.modelPosition component" % prefix)


def validate_request(payload):
    if not isinstance(payload, dict):
        raise ValueError("Request body must be a JSON object.")

    job_id = payload.get("jobId")
    if not isinstance(job_id, str) or not job_id.strip():
        raise ValueError("jobId is required.")

    inputs = payload.get("inputs")
    if inputs is not None:
        if not isinstance(inputs, list) or not 1 <= len(inputs) <= 20:
            raise ValueError("inputs must be an array containing 1 to 20 models.")
        for idx, item in enumerate(inputs):
            validate_model_input(item, "inputs[%d]" % idx)
    else:
        validate_model_input(required_object(payload, "input"), "input")

    output = required_object(payload, "output")
    output_path = output.get("filePath")
    if not isinstance(output_path, str) or not os.path.isabs(output_path):
        raise ValueError("output.filePath must be an absolute path.")
    if output.get("format") != "PNG" or output.get("colorDepth") != 8:
        raise ValueError("Only 8-bit PNG output is supported.")
    if not isinstance(output.get("transparentBackground", False), bool):
        raise ValueError("output.transparentBackground must be a boolean.")
    for dimension in ("width", "height"):
        value = output.get(dimension)
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 4096:
            raise ValueError("output dimensions must be integers between 1 and 4096.")

    engine = required_object(payload, "renderEngine")
    finite_number(engine.get("maxTimeBudgetSec", 10.0), "renderEngine.maxTimeBudgetSec", 0.1, 600.0)
    finite_number(engine.get("adaptiveThreshold", 0.03), "renderEngine.adaptiveThreshold", 0.0, 1.0)
    if engine.get("denoisePasses", "RGB_ALBEDO_NORMAL") != "RGB_ALBEDO_NORMAL":
        raise ValueError("Only RGB_ALBEDO_NORMAL denoising is supported.")
    if not isinstance(engine.get("useDenoise", True), bool):
        raise ValueError("renderEngine.useDenoise must be a boolean.")
    if isinstance(engine.get("samples", 24), bool) or not isinstance(engine.get("samples", 24), int):
        raise ValueError("renderEngine.samples must be an integer.")
    if not 1 <= engine.get("samples", 24) <= 4096:
        raise ValueError("renderEngine.samples must be between 1 and 4096.")
    if isinstance(engine.get("maxBounces", 4), bool) or not isinstance(engine.get("maxBounces", 4), int):
        raise ValueError("renderEngine.maxBounces must be an integer.")
    if not 0 <= engine.get("maxBounces", 4) <= 64:
        raise ValueError("renderEngine.maxBounces must be between 0 and 64.")
    color_management = required_object(engine, "colorManagement")
    if color_management.get("viewTransform", "AgX") not in ("AgX", "Filmic"):
        raise ValueError("renderEngine.colorManagement.viewTransform must be AgX or Filmic.")
    if not isinstance(color_management.get("look", "AgX - Punchy"), str):
        raise ValueError("renderEngine.colorManagement.look must be a string.")
    finite_number(color_management.get("exposure", 0.15), "renderEngine.colorManagement.exposure", -10.0, 10.0)

    camera = required_object(payload, "camera")
    finite_number(camera.get("focalLengthMm", 65.0), "camera.focalLengthMm", 1.0, 300.0)
    finite_number(camera.get("fStop", 2.8), "camera.fStop", 0.1, 128.0)
    if not isinstance(camera.get("dofEnabled", False), bool):
        raise ValueError("camera.dofEnabled must be a boolean.")
    rotation = camera.get("rotation")
    if rotation is not None:
        if not isinstance(rotation, list) or len(rotation) != 4:
            raise ValueError("camera.rotation must contain four quaternion components.")
        for component in rotation:
            finite_number(component, "camera.rotation component")
        if sum(float(component) ** 2 for component in rotation) <= 1e-12:
            raise ValueError("camera.rotation must not be a zero quaternion.")

    studio = required_object(payload, "studio")
    wall = required_object(studio, "wall")
    floor = required_object(studio, "floor")
    hdri = required_object(studio, "hdri")
    finite_number(wall.get("curvatureRadius", 1.2), "studio.wall.curvatureRadius", 0.1, 3.0)
    finite_number(wall.get("distanceFromCenter", 3.5), "studio.wall.distanceFromCenter", 1.5, 8.0)
    finite_number(wall.get("roughness", 0.85), "studio.wall.roughness", 0.0, 1.0)
    finite_number(floor.get("roughness", 0.45), "studio.floor.roughness", 0.0, 1.0)
    finite_number(floor.get("specular", 0.35), "studio.floor.specular", 0.0, 1.0)
    material_type = str(floor.get("materialType", "MATTE_PAPER")).upper()
    if material_type not in (
        "MATTE_PAPER",
        "STUDIO_PLASTER",
        "POLISHED_CONCRETE",
        "GLOSSY_ACRYLIC",
        "BRUSHED_METAL",
        "WOOD_FLOOR",
        "GLASS",
        "MIRROR",
        "BRICK",
    ):
        raise ValueError("Unsupported studio.floor.materialType: %s" % material_type)
    if not isinstance(wall.get("gradientEnabled", False), bool):
        raise ValueError("studio.wall.gradientEnabled must be a boolean.")
    if not isinstance(floor.get("shadowCatcherOnly", False), bool):
        raise ValueError("studio.floor.shadowCatcherOnly must be a boolean.")
    if not isinstance(hdri.get("enabled", False), bool):
        raise ValueError("studio.hdri.enabled must be a boolean.")
    finite_number(hdri.get("strength", 0.4), "studio.hdri.strength", 0.0, 10.0)
    finite_number(hdri.get("rotationDeg", 0.0), "studio.hdri.rotationDeg", -360.0, 360.0)
    backdrop_type = str(studio.get("backdropType", "CYCLORAMA")).upper()
    if backdrop_type not in (
        "CYCLORAMA",
        "CORNER",
        "BRICK_WALL",
        "FLOOR_ONLY",
        "FLAT",
        "PEDESTAL",
        "ARCH_PEDESTAL",
        "SHADOW_CATCHER",
        "TRANSPARENT_SHADOW",
    ):
        raise ValueError("Unsupported studio.backdropType: %s" % backdrop_type)
    for section, color_fields in ((wall, ("colorHex", "gradientTopHex")), (floor, ("colorHex",))):
        for color_field in color_fields:
            if color_field in section:
                hex_to_linear_rgb(section[color_field])
    if hdri.get("enabled", False):
        hdri_file = hdri.get("filePath")
        hdri_asset_id = hdri.get("assetId")
        if isinstance(hdri_file, str) and hdri_file.strip():
            if not os.path.isabs(hdri_file) or not os.path.isfile(hdri_file):
                raise ValueError("studio.hdri.filePath must point to an existing HDRI file.")
            if os.path.splitext(hdri_file)[1].lower() not in (".hdr", ".exr"):
                raise ValueError("studio.hdri.filePath must be a .hdr or .exr file.")
        else:
            if not isinstance(hdri_asset_id, str) or not hdri_asset_id:
                raise ValueError("studio.hdri.filePath or studio.hdri.assetId is required when HDRI is enabled.")
            if not all(character.isalnum() or character in ("_", "-") for character in hdri_asset_id):
                raise ValueError("studio.hdri.assetId may only contain letters, numbers, underscores, and hyphens.")
    lights = payload.get("lights", [])
    if not isinstance(lights, list) or len(lights) > 6:
        raise ValueError("lights must be an array containing at most six lights.")
    for index, light in enumerate(lights):
        if not isinstance(light, dict):
            raise ValueError("lights[%d] must be an object." % index)
        shape = str(light.get("shape", "RECTANGLE")).upper()
        if shape not in ("RECTANGLE", "DISK", "SPOT"):
            raise ValueError("Unsupported lights[%d].shape: %s" % (index, shape))
        if str(light.get("colorMode", "KELVIN")).upper() not in ("KELVIN", "RGB"):
            raise ValueError("lights[%d].colorMode must be KELVIN or RGB." % index)
        if str(light.get("colorMode", "KELVIN")).upper() == "RGB":
            hex_to_linear_rgb(light.get("colorHex", "#FFFFFF"))
        kelvin = light.get("kelvin", 5500)
        if isinstance(kelvin, bool) or not isinstance(kelvin, int) or not 2200 <= kelvin <= 10000:
            raise ValueError("lights[%d].kelvin must be an integer between 2200 and 10000." % index)
        for field, minimum, maximum in (
            ("powerWatts", 0.0, 2000.0),
            ("sizeX", 0.001, 100.0),
            ("sizeY", 0.001, 100.0),
            ("azimuthDeg", -180.0, 180.0),
            ("elevationDeg", 0.0, 90.0),
            ("distance", 1.0, 6.0),
            ("spreadDeg", 15.0, 180.0),
        ):
            finite_number(light.get(field, 0.0), "lights[%d].%s" % (index, field), minimum, maximum)
        if not isinstance(light.get("enabled", True), bool):
            raise ValueError("lights[%d].enabled must be a boolean." % index)

    return payload


def srgb_to_linear(channel):
    channel = max(0.0, min(1.0, channel))
    if channel <= 0.04045:
        return channel / 12.92
    return ((channel + 0.055) / 1.055) ** 2.4


def hex_to_linear_rgb(value):
    if not isinstance(value, str) or len(value) != 7 or value[0] != "#":
        raise ValueError("Color must be a #RRGGBB hex string.")
    try:
        rgb = tuple(int(value[index : index + 2], 16) / 255.0 for index in (1, 3, 5))
    except ValueError as error:
        raise ValueError("Color must be a #RRGGBB hex string.") from error
    return tuple(srgb_to_linear(channel) for channel in rgb)


def color_temperature_rgb(kelvin):
    temperature = max(1000.0, min(40000.0, float(kelvin))) / 100.0
    if temperature <= 66.0:
        red = 255.0
        green = 99.4708025861 * math.log(temperature) - 161.1195681661
        blue = 0.0 if temperature <= 19.0 else 138.5177312231 * math.log(temperature - 10.0) - 305.0447927307
    else:
        red = 329.698727446 * (temperature - 60.0) ** -0.1332047592
        green = 288.1221695283 * (temperature - 60.0) ** -0.0755148492
        blue = 255.0
    srgb = tuple(max(0.0, min(255.0, channel)) / 255.0 for channel in (red, green, blue))
    return tuple(srgb_to_linear(channel) for channel in srgb)


def object_world_bounds(objects):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    minimum = Vector((float("inf"), float("inf"), float("inf")))
    maximum = Vector((float("-inf"), float("-inf"), float("-inf")))
    found = False
    for obj in objects:
        if obj.type != "MESH":
            continue
        evaluated = obj.evaluated_get(depsgraph)
        for corner in evaluated.bound_box:
            point = evaluated.matrix_world @ Vector(corner)
            minimum.x = min(minimum.x, point.x)
            minimum.y = min(minimum.y, point.y)
            minimum.z = min(minimum.z, point.z)
            maximum.x = max(maximum.x, point.x)
            maximum.y = max(maximum.y, point.y)
            maximum.z = max(maximum.z, point.z)
            found = True
    if not found:
        raise ValueError("The GLB contains no renderable mesh objects.")
    return minimum, maximum


def material_profile(material):
    metallic = 0.0
    roughness = 0.5
    transmission = 0.0
    alpha = 1.0
    if material.use_nodes and material.node_tree:
        for node in material.node_tree.nodes:
            if node.type != "BSDF_PRINCIPLED":
                continue
            metallic_socket = node.inputs.get("Metallic")
            roughness_socket = node.inputs.get("Roughness")
            transmission_socket = node.inputs.get("Transmission Weight") or node.inputs.get("Transmission")
            alpha_socket = node.inputs.get("Alpha")
            if metallic_socket:
                metallic = float(metallic_socket.default_value)
            if roughness_socket:
                roughness = float(roughness_socket.default_value)
            if transmission_socket:
                transmission = float(transmission_socket.default_value)
            if alpha_socket:
                alpha = float(alpha_socket.default_value)
            break
    surface_method = getattr(material, "surface_render_method", "")
    transparent = (
        transmission > 0.1
        or alpha < 0.999
        or material.diffuse_color[3] < 0.999
        or surface_method == "BLENDED"
        or material.get("alpha_mode") == "BLEND"
    )
    return metallic, roughness, transmission, transparent


def analyze_model(objects):
    triangle_count = 0
    metallic_values = []
    roughness_values = []
    is_transparent = False
    depsgraph = None
    for obj in objects:
        if obj.type != "MESH":
            continue
        if obj.modifiers:
            if depsgraph is None:
                depsgraph = bpy.context.evaluated_depsgraph_get()
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh()
            try:
                mesh.calc_loop_triangles()
                triangle_count += len(mesh.loop_triangles)
            finally:
                evaluated.to_mesh_clear()
        else:
            triangle_count += sum(max(1, len(poly.vertices) - 2) for poly in obj.data.polygons)
        for material in obj.data.materials:
            if material is None:
                continue
            metallic, roughness, _transmission, transparent = material_profile(material)
            metallic_values.append(metallic)
            roughness_values.append(roughness)
            is_transparent = is_transparent or transparent

    metallic_average = sum(metallic_values) / len(metallic_values) if metallic_values else 0.0
    roughness_average = sum(roughness_values) / len(roughness_values) if roughness_values else 0.5
    high_poly = triangle_count > 300000
    recommendations = ["dark_tech_rim", "luxury_metal_glass"] if metallic_average >= 0.5 else ["warm_daylight"]
    warnings = []
    if high_poly:
        warnings.append("Model exceeds 300,000 triangles; render samples reduced to 16.")
    if is_transparent:
        warnings.append("Transparent or transmissive material detected; glass bounce safeguards enabled.")
    if roughness_average >= 0.8 and metallic_average < 0.5:
        warnings.append("Predominantly matte materials detected; Warm Daylight is recommended.")

    return {
        "triangleCount": triangle_count,
        "averageMetallic": metallic_average,
        "averageRoughness": roughness_average,
        "isHighPoly": high_poly,
        "isTransparent": is_transparent,
        "recommendedPresetIds": recommendations,
        "warnings": warnings,
    }


def remove_cached_model():
    global CACHED_MODELS, CACHED_MODEL_ANALYSIS
    for entry in CACHED_MODELS:
        for obj in list(entry["objects"]):
            if obj.name in bpy.data.objects:
                bpy.data.objects.remove(obj, do_unlink=True)
        for root_key in ("inner_root", "outer_root"):
            root_obj = entry.get(root_key)
            if root_obj and root_obj.name in bpy.data.objects:
                bpy.data.objects.remove(root_obj, do_unlink=True)
        while True:
            removable = [
                collection
                for collection in entry["collections"]
                if collection.name in bpy.data.collections and not collection.objects and not collection.children
            ]
            if not removable:
                break
            for collection in removable:
                bpy.data.collections.remove(collection)
    CACHED_MODELS = []
    CACHED_MODEL_ANALYSIS = None


def _collect_action_frames(action, frames_out, frame_offset=0.0, scale=1.0, clip_range=None):
    if action is None or not getattr(action, "fcurves", None):
        return
    for fcurve in action.fcurves:
        for keyframe in fcurve.keyframe_points:
            frame_value = frame_offset + float(keyframe.co.x) * scale
            if clip_range is not None:
                if frame_value < clip_range[0] - 1e-4 or frame_value > clip_range[1] + 1e-4:
                    continue
            frames_out.append(frame_value)


def _scan_anim_data(anim_data, frames_out, span_frames):
    if anim_data is None:
        return
    if anim_data.action is not None:
        _collect_action_frames(anim_data.action, frames_out)
    if getattr(anim_data, "nla_tracks", None):
        for track in anim_data.nla_tracks:
            if getattr(track, "mute", False):
                continue
            for strip in track.strips:
                if getattr(strip, "mute", False):
                    continue
                strip_start = float(strip.frame_start)
                strip_end = float(strip.frame_end)
                if strip_end > strip_start:
                    span_frames.append(strip_start)
                    span_frames.append(strip_end)
                if getattr(strip, "action", None) is not None:
                    strip_scale = float(getattr(strip, "scale", 1.0) or 1.0)
                    action_start = float(getattr(strip, "action_frame_start", 0.0))
                    offset = strip_start - action_start * strip_scale
                    _collect_action_frames(strip.action, frames_out, offset, strip_scale, (strip_start, strip_end))


def scan_animation_metadata(objects, scene_meta=None):
    keyframe_frames = []
    nla_span_frames = []
    for obj in objects:
        _scan_anim_data(getattr(obj, "animation_data", None), keyframe_frames, nla_span_frames)
        data = getattr(obj, "data", None)
        if data is not None:
            _scan_anim_data(getattr(data, "animation_data", None), keyframe_frames, nla_span_frames)
            shape_keys = getattr(data, "shape_keys", None)
            if shape_keys is not None:
                _scan_anim_data(getattr(shape_keys, "animation_data", None), keyframe_frames, nla_span_frames)

    all_frames = keyframe_frames + nla_span_frames
    scene_fps = (scene_meta or {}).get("sceneFps")
    if scene_fps is None:
        fps_base = float(bpy.context.scene.render.fps_base or 1.0)
        scene_fps = max(1, int(round(float(bpy.context.scene.render.fps) / fps_base)))

    if all_frames:
        min_frame = int(math.floor(min(all_frames)))
        max_frame = int(math.ceil(max(all_frames)))
        return {
            "hasAnimation": max_frame > min_frame,
            "startFrame": min_frame,
            "endFrame": max_frame,
            "fps": int(scene_fps),
            "keyframeCount": len(keyframe_frames),
        }

    fallback_start = (scene_meta or {}).get("sceneStartFrame")
    fallback_end = (scene_meta or {}).get("sceneEndFrame")
    return {
        "hasAnimation": False,
        "startFrame": int(fallback_start) if fallback_start is not None else int(bpy.context.scene.frame_start),
        "endFrame": int(fallback_end) if fallback_end is not None else int(bpy.context.scene.frame_end),
        "fps": int(scene_fps),
        "keyframeCount": 0,
    }


def append_blend_models_isolated(blend_path, collection_name):
    active_scene = bpy.context.scene
    scenes_before = set(bpy.data.scenes)
    objects_before = set(bpy.data.objects)
    collections_before = set(bpy.data.collections)
    worlds_before = set(bpy.data.worlds)
    cameras_before = set(bpy.data.cameras)
    lights_before = set(bpy.data.lights)

    src_frame_start = None
    src_frame_end = None
    src_fps = None
    with bpy.data.libraries.load(blend_path, link=False) as (data_from, data_to):
        if data_from.scenes:
            data_to.scenes = [data_from.scenes[0]]
    loaded_scenes = [s for s in bpy.data.scenes if s not in scenes_before]
    if loaded_scenes:
        src_scene = loaded_scenes[0]
        src_frame_start = int(src_scene.frame_start)
        src_frame_end = int(src_scene.frame_end)
        fps_base = float(src_scene.render.fps_base or 1.0)
        src_fps = max(1, int(round(float(src_scene.render.fps) / fps_base)))
        for s in loaded_scenes:
            bpy.data.scenes.remove(s, do_unlink=True)
    for obj in list(bpy.data.objects):
        if obj not in objects_before:
            bpy.data.objects.remove(obj, do_unlink=True)
    for world in list(bpy.data.worlds):
        if world not in worlds_before:
            bpy.data.worlds.remove(world, do_unlink=True)
    for cam in list(bpy.data.cameras):
        if cam not in cameras_before:
            bpy.data.cameras.remove(cam, do_unlink=True)
    for light in list(bpy.data.lights):
        if light not in lights_before:
            bpy.data.lights.remove(light, do_unlink=True)
    for col in list(bpy.data.collections):
        if col not in collections_before:
            bpy.data.collections.remove(col, do_unlink=True)

    objects_before = set(bpy.data.objects)
    with bpy.data.libraries.load(blend_path, link=False) as (data_from, data_to):
        data_to.objects = list(data_from.objects)

    dedicated_collection = bpy.data.collections.new(collection_name)
    active_scene.collection.children.link(dedicated_collection)

    kept_objects = []
    discarded_objects = []
    for obj in [o for o in bpy.data.objects if o not in objects_before]:
        if obj.type in ("MESH", "ARMATURE"):
            kept_objects.append(obj)
        else:
            discarded_objects.append(obj)

    kept_set = set(kept_objects)
    for obj in kept_objects:
        if obj.parent is not None and obj.parent not in kept_set:
            world_matrix = obj.matrix_world.copy()
            obj.parent = None
            obj.matrix_world = world_matrix

    for obj in discarded_objects:
        if obj.name in bpy.data.objects:
            bpy.data.objects.remove(obj, do_unlink=True)

    for obj in kept_objects:
        if obj.name not in dedicated_collection.objects:
            dedicated_collection.objects.link(obj)

    for world in list(bpy.data.worlds):
        if world not in worlds_before:
            bpy.data.worlds.remove(world, do_unlink=True)
    for cam in list(bpy.data.cameras):
        if cam not in cameras_before:
            bpy.data.cameras.remove(cam, do_unlink=True)
    for light in list(bpy.data.lights):
        if light not in lights_before:
            bpy.data.lights.remove(light, do_unlink=True)

    return kept_objects, [dedicated_collection], {
        "sceneStartFrame": src_frame_start,
        "sceneEndFrame": src_frame_end,
        "sceneFps": src_fps,
    }


TEXTURE_IMAGE_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".tga", ".tif", ".tiff", ".bmp", ".webp", ".exr", ".hdr", ".dds",
}


def _index_texture_files(source_dir):
    by_name = {}
    by_stem = {}
    if not source_dir or not os.path.isdir(source_dir):
        return by_name, by_stem

    search_roots = [source_dir]
    parent_dir = os.path.dirname(source_dir)
    if parent_dir and parent_dir != source_dir:
        for sub in ("textures", "Textures", "tex", "Tex", "maps", "Maps", "images", "Images"):
            candidate = os.path.join(parent_dir, sub)
            if os.path.isdir(candidate):
                search_roots.append(candidate)

    visited = 0
    max_files = 4000
    for root_dir in search_roots:
        root_depth = root_dir.rstrip(os.sep).count(os.sep)
        for current_root, dirs, files in os.walk(root_dir):
            if current_root.rstrip(os.sep).count(os.sep) - root_depth >= 4:
                dirs[:] = []
            for filename in files:
                visited += 1
                if visited > max_files:
                    return by_name, by_stem
                ext = os.path.splitext(filename)[1].lower()
                if ext not in TEXTURE_IMAGE_EXTENSIONS:
                    continue
                full_path = os.path.join(current_root, filename)
                lower_name = filename.lower()
                stem = os.path.splitext(lower_name)[0]
                if lower_name not in by_name:
                    by_name[lower_name] = full_path
                if stem not in by_stem:
                    by_stem[stem] = full_path
    return by_name, by_stem


def _iter_object_materials(obj):
    seen = set()
    if getattr(obj, "material_slots", None):
        for slot in obj.material_slots:
            if slot.material is not None and slot.material not in seen:
                seen.add(slot.material)
                yield slot.material
    if getattr(obj, "data", None) is not None and getattr(obj.data, "materials", None):
        for mat in obj.data.materials:
            if mat is not None and mat not in seen:
                seen.add(mat)
                yield mat


def _collect_object_images(objects):
    images = set()
    for obj in objects:
        if obj.type != "MESH" or obj.data is None:
            continue
        for mat in _iter_object_materials(obj):
            if not mat.use_nodes or mat.node_tree is None:
                continue
            for node in mat.node_tree.nodes:
                if node.type == "TEX_IMAGE" and node.image is not None:
                    images.add(node.image)
    for img in bpy.data.images:
        if img.name not in ("Render Result", "Viewer Node") and img.source == "FILE":
            images.add(img)
    return images


def _parse_mtl_textures(obj_path):
    source_dir = os.path.dirname(os.path.realpath(obj_path))
    mtl_paths = []
    try:
        with open(obj_path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                stripped = line.strip()
                if stripped.lower().startswith("mtllib "):
                    rel_mtl = stripped[7:].strip()
                    cand = os.path.join(source_dir, rel_mtl)
                    if os.path.isfile(cand):
                        mtl_paths.append(cand)
                elif stripped.startswith("v ") and mtl_paths:
                    break
    except OSError:
        return {}
    if not mtl_paths:
        default_mtl = os.path.splitext(obj_path)[0] + ".mtl"
        if os.path.isfile(default_mtl):
            mtl_paths.append(default_mtl)

    mat_maps = {}
    current_mat = None
    for mtl_path in mtl_paths:
        try:
            with open(mtl_path, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    stripped = line.strip()
                    if not stripped or stripped.startswith("#"):
                        continue
                    parts = stripped.split(None, 1)
                    if len(parts) < 2:
                        continue
                    key = parts[0].lower()
                    val = parts[1].strip()
                    if key == "newmtl":
                        current_mat = val
                        mat_maps.setdefault(current_mat, {})
                    elif current_mat is not None and key in ("map_kd", "map_bump", "bump", "map_ns", "map_pr", "map_pm", "map_ke", "map_d"):
                        # Strip optional MTL texture flags like -bm 1.0 or -s 1 1 1
                        tokens = val.split()
                        tex_ref = val
                        idx = 0
                        while idx < len(tokens) and tokens[idx].startswith("-"):
                            flag = tokens[idx].lower()
                            idx += 2 if flag in ("-bm", "-mm", "-clamp", "-imfchan", "-blendu", "-blendv", "-boost") else 4 if flag in ("-o", "-s", "-t") else 1
                        if idx < len(tokens):
                            tex_ref = " ".join(tokens[idx:])
                        mat_maps[current_mat][key] = tex_ref
        except OSError:
            continue
    return mat_maps


def _apply_missing_obj_mtl_textures(obj_path, imported_objects):
    mat_maps = _parse_mtl_textures(obj_path)
    if not mat_maps:
        return
    source_dir = os.path.dirname(os.path.realpath(obj_path))
    by_name, by_stem = _index_texture_files(source_dir)

    mat_maps_lower = {k.lower().strip(): v for k, v in mat_maps.items()}

    def _find_tex(tex_ref):
        rel = tex_ref.strip().strip('"').replace("\\", os.sep).replace("/", os.sep)
        cand = os.path.join(source_dir, rel)
        if os.path.isfile(cand):
            return cand
        base = os.path.basename(rel).lower()
        if base in by_name:
            return by_name[base]
        stem = os.path.splitext(base)[0]
        return by_stem.get(stem)

    for obj in imported_objects:
        if obj.type != "MESH" or obj.data is None:
            continue
        for mat in _iter_object_materials(obj):
            base_mat_name = mat.name.split(".")[0]
            maps = (
                mat_maps.get(mat.name)
                or mat_maps.get(base_mat_name)
                or mat_maps_lower.get(mat.name.lower().strip())
                or mat_maps_lower.get(base_mat_name.lower().strip())
            )
            mat.use_nodes = True
            nodes = mat.node_tree.nodes
            links = mat.node_tree.links
            principled = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            if principled is None:
                continue

            # Guard against common broken .mtl files that write 'd 0.0' on opaque textured models.
            has_alpha_map = bool(maps and "map_d" in maps)
            alpha_sock = principled.inputs.get("Alpha")
            if alpha_sock is not None and not has_alpha_map:
                if not alpha_sock.is_linked and float(alpha_sock.default_value) <= 0.001:
                    alpha_sock.default_value = 1.0
                elif alpha_sock.is_linked:
                    from_node = alpha_sock.links[0].from_node
                    if from_node.type != "TEX_IMAGE":
                        has_tex_upstream = any(n.type == "TEX_IMAGE" for n in nodes if any(o.is_linked for o in n.outputs))
                        if from_node.type == "MATH" and any(abs(float(inp.default_value)) <= 1e-4 for inp in from_node.inputs if not inp.is_linked):
                            links.remove(alpha_sock.links[0])
                            alpha_sock.default_value = 1.0

            if not maps:
                continue
            for key, socket_name, colorspace in (
                ("map_kd", "Base Color", "sRGB"),
                ("map_pm", "Metallic", "Non-Color"),
                ("map_pr", "Roughness", "Non-Color"),
                ("map_ke", "Emission Color", "sRGB"),
                ("map_d", "Alpha", "Non-Color"),
            ):
                if key not in maps:
                    continue
                sock = principled.inputs.get(socket_name)
                if sock is None:
                    continue
                if sock.is_linked:
                    linked_node = sock.links[0].from_node
                    if linked_node.type == "TEX_IMAGE" and linked_node.image is not None and linked_node.image.size[0] > 0:
                        continue
                found = _find_tex(maps[key])
                if not found:
                    continue
                img = bpy.data.images.load(found, check_existing=False)
                try:
                    img.colorspace_settings.name = colorspace
                except Exception:
                    pass
                try:
                    img.pack()
                except Exception:
                    pass
                if sock.is_linked and sock.links[0].from_node.type == "TEX_IMAGE":
                    tex_node = sock.links[0].from_node
                    tex_node.image = img
                else:
                    tex_node = nodes.new("ShaderNodeTexImage")
                    tex_node.image = img
                    links.new(tex_node.outputs["Color"], sock)


def resolve_and_pack_textures(source_path, imported_objects):
    source_dir = os.path.dirname(os.path.realpath(source_path)) if source_path else ""
    images = _collect_object_images(imported_objects)
    if not images:
        return

    by_name = None
    by_stem = None
    for img in images:
        if img.packed_file is not None and img.size[0] > 0:
            continue
        raw_fp = (img.filepath or "").strip()
        resolved = None
        candidates = []
        if raw_fp:
            if source_dir:
                candidates.append(bpy.path.abspath(raw_fp, start=source_dir))
                rel = raw_fp.lstrip("/\\").replace("\\", os.sep).replace("/", os.sep)
                candidates.append(os.path.join(source_dir, rel))
                parent_dir = os.path.dirname(source_dir)
                if parent_dir:
                    candidates.append(os.path.join(parent_dir, rel))
            if os.path.isabs(raw_fp):
                candidates.append(raw_fp)

        for cand in candidates:
            if cand and os.path.isfile(cand):
                resolved = cand
                break

        if resolved is None and source_dir:
            if by_name is None:
                by_name, by_stem = _index_texture_files(source_dir)
            base_candidates = []
            if raw_fp:
                base_candidates.append(os.path.basename(raw_fp.replace("\\", "/")).lower())
            if img.name:
                base_candidates.append(os.path.basename(img.name.replace("\\", "/")).lower())
            for base in base_candidates:
                if base in by_name:
                    resolved = by_name[base]
                    break
                stem = os.path.splitext(base)[0]
                if stem in by_stem:
                    resolved = by_stem[stem]
                    break

        if resolved and os.path.isfile(resolved):
            try:
                old_colorspace = img.colorspace_settings.name
            except Exception:
                old_colorspace = None
            new_img = bpy.data.images.load(resolved, check_existing=False)
            if old_colorspace:
                try:
                    new_img.colorspace_settings.name = old_colorspace
                except Exception:
                    pass
            try:
                new_img.pack()
            except Exception:
                pass
            if new_img != img:
                img.user_remap(new_img)
                try:
                    bpy.data.images.remove(img)
                except Exception:
                    pass
            continue
        if img.packed_file is None and img.filepath and os.path.isfile(bpy.path.abspath(img.filepath)):
            try:
                img.pack()
            except Exception:
                pass


def ensure_gltf_exportable_materials(imported_objects):
    for obj in imported_objects:
        if obj.type != "MESH" or obj.data is None:
            continue
        mesh = obj.data
        color_attrs = getattr(mesh, "color_attributes", None)
        active_color_name = None
        if color_attrs and len(color_attrs) > 0:
            active_attr = color_attrs.active_color or color_attrs[0]
            active_color_name = active_attr.name

        existing_mats = list(_iter_object_materials(obj))
        # Ensure meshes with vertex colors (e.g. Tripo AI / scanner OBJ, PLY, FBX, GLB) always have a material.
        if active_color_name and not existing_mats:
            vmat = bpy.data.materials.new(name=f"Studio10_VertexColor_{obj.name}")
            vmat.use_nodes = True
            nodes = vmat.node_tree.nodes
            links = vmat.node_tree.links
            principled = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            if principled is not None:
                principled.inputs["Roughness"].default_value = 0.55
                principled.inputs["Metallic"].default_value = 0.0
                vcol_node = nodes.new("ShaderNodeVertexColor")
                vcol_node.layer_name = active_color_name
                links.new(vcol_node.outputs["Color"], principled.inputs["Base Color"])
            if len(mesh.materials) == 0:
                mesh.materials.append(vmat)
            else:
                for idx in range(len(mesh.materials)):
                    if mesh.materials[idx] is None:
                        mesh.materials[idx] = vmat
            existing_mats = [vmat]

        for mat in existing_mats:
            if not mat.use_nodes:
                mat.use_nodes = True
            if mat.node_tree is None:
                continue
            nodes = mat.node_tree.nodes
            links = mat.node_tree.links
            principled = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            tex_nodes = [node for node in nodes if node.type == "TEX_IMAGE" and node.image is not None]
            output_node = next((node for node in nodes if node.type == "OUTPUT_MATERIAL"), None)
            if principled is None:
                if (tex_nodes or active_color_name) and output_node is not None:
                    principled = nodes.new("ShaderNodeBsdfPrincipled")
                    links.new(principled.outputs["BSDF"], output_node.inputs["Surface"])
            if principled is not None:
                base_sock = principled.inputs.get("Base Color")
                if base_sock is not None and not base_sock.is_linked:
                    if tex_nodes:
                        links.new(tex_nodes[0].outputs["Color"], base_sock)
                    elif active_color_name:
                        has_vcol = any(n.type in ("VERTEX_COLOR", "ATTRIBUTE") for n in nodes)
                        if not has_vcol:
                            vcol_node = nodes.new("ShaderNodeVertexColor")
                            vcol_node.layer_name = active_color_name
                            links.new(vcol_node.outputs["Color"], base_sock)


def load_or_reuse_models(model_inputs):
    global CACHED_MODELS, CACHED_MODEL_ANALYSIS
    requested_keys = []
    for model_input in model_inputs:
        filepath = os.path.normcase(os.path.realpath(model_input["glbPath"]))
        stat = os.stat(filepath)
        signature = (stat.st_size, stat.st_mtime_ns)
        requested_keys.append((filepath, signature))

    if len(CACHED_MODELS) == len(requested_keys) and all(
        entry["path"] == path and entry["signature"] == sig
        for entry, (path, sig) in zip(CACHED_MODELS, requested_keys)
    ):
        return True

    remove_cached_model()
    new_entries = []
    all_objects = []
    for idx, (filepath, signature) in enumerate(requested_keys):
        extension = os.path.splitext(filepath)[1].lower()
        scene_meta = None
        if extension == ".blend":
            imported_objects, imported_collections, scene_meta = append_blend_models_isolated(
                filepath,
                f"Studio10_ModelCollection_{idx}",
            )
            resolve_and_pack_textures(filepath, imported_objects)
        else:
            objects_before = set(bpy.data.objects)
            collections_before = set(bpy.data.collections)
            bpy.ops.import_scene.gltf(filepath=filepath)
            imported_objects = [obj for obj in bpy.data.objects if obj not in objects_before]
            imported_collections = [collection for collection in bpy.data.collections if collection not in collections_before]

        meshes = [obj for obj in imported_objects if obj.type == "MESH"]
        if not meshes:
            for obj in imported_objects:
                if obj.name in bpy.data.objects:
                    bpy.data.objects.remove(obj, do_unlink=True)
            remove_cached_model()
            raise ValueError("The selected 3D model did not contain any mesh objects.")

        ensure_gltf_exportable_materials(imported_objects)

        animation_meta = scan_animation_metadata(imported_objects, scene_meta)
        outer_root = bpy.data.objects.new(f"Studio10_ModelOuter_{idx}", None)
        inner_root = bpy.data.objects.new(f"Studio10_ModelInner_{idx}", None)
        bpy.context.scene.collection.objects.link(outer_root)
        bpy.context.scene.collection.objects.link(inner_root)
        inner_root.parent = outer_root

        # Preserve parent-child hierarchy and keyframe transforms by keeping inner_root at identity during parenting.
        imported_set = set(imported_objects)
        for obj in imported_objects:
            if obj.parent not in imported_set:
                obj.parent = inner_root
                obj.matrix_parent_inverse.identity()

        new_entries.append({
            "path": filepath,
            "signature": signature,
            "objects": imported_objects,
            "collections": imported_collections,
            "inner_root": inner_root,
            "outer_root": outer_root,
            "animation": animation_meta,
        })
        all_objects.extend(imported_objects)

    CACHED_MODELS = new_entries
    CACHED_MODEL_ANALYSIS = analyze_model(all_objects)
    return False


def normalize_models(model_inputs, reference_frame=None):
    if not CACHED_MODELS or len(CACHED_MODELS) != len(model_inputs):
        raise RuntimeError("The 3D models were not loaded.")

    if reference_frame is not None:
        bpy.context.scene.frame_set(int(reference_frame))
    else:
        anim_starts = [entry["animation"]["startFrame"] for entry in CACHED_MODELS if entry.get("animation", {}).get("hasAnimation")]
        if anim_starts:
            bpy.context.scene.frame_set(min(anim_starts))

    y_up_to_z_up = Quaternion((math.sqrt(0.5), math.sqrt(0.5), 0.0, 0.0))
    all_objects = []
    for entry, model_input in zip(CACHED_MODELS, model_inputs):
        outer_root = entry["outer_root"]
        inner_root = entry["inner_root"]
        outer_root.location = (0.0, 0.0, 0.0)
        outer_root.rotation_mode = "QUATERNION"
        outer_root.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        inner_root.location = (0.0, 0.0, 0.0)
        inner_root.scale = (1.0, 1.0, 1.0)

        minimum, maximum = object_world_bounds(entry["objects"])
        dimensions = maximum - minimum
        longest_edge = max(dimensions)
        if longest_edge <= 1e-8:
            raise ValueError("The imported 3D model has zero-size bounds and cannot be normalized.")

        if model_input.get("autoNormalize", True):
            target_scale = float(model_input.get("targetScaleMeters", 1.0))
            uniform_scale = target_scale / longest_edge
        else:
            uniform_scale = 1.0
        inner_root.scale = (uniform_scale, uniform_scale, uniform_scale)
        minimum *= uniform_scale
        maximum *= uniform_scale
        offset_x = -(minimum.x + maximum.x) / 2.0
        offset_y = -(minimum.y + maximum.y) / 2.0
        half_height = (maximum.z - minimum.z) / 2.0
        align_bottom = model_input.get("alignBottomToZero", True)
        offset_z = -(minimum.z + maximum.z) / 2.0 if align_bottom else 0.0
        inner_root.location = Vector((offset_x, offset_y, offset_z))

        rotation = model_input.get("modelRotationDeg", [0.0, 0.0, 0.0])
        q_three = Euler(tuple(math.radians(float(angle)) for angle in rotation), "XYZ").to_quaternion()
        outer_root.rotation_quaternion = (y_up_to_z_up @ q_three @ y_up_to_z_up.inverted()).normalized()
        position = model_input.get("modelPosition") or [0.0, 0.0, 0.0]
        base_z = half_height if align_bottom else 0.0
        outer_root.location = Vector((float(position[0]), float(position[1]), float(position[2]) + base_z))
        all_objects.extend(entry["objects"])

    minimum, maximum = object_world_bounds(all_objects)
    dimensions = maximum - minimum
    center = (minimum + maximum) / 2.0
    radius = dimensions.length / 2.0
    return {
        "minimum": minimum,
        "maximum": maximum,
        "center": center,
        "radius": radius,
        "dimensions": dimensions,
    }


def create_material(name, base_color, roughness, specular, gradient_top=None, gradient_height=3.0):
    material = bpy.data.materials.new(name=name)
    material.diffuse_color = (*base_color, 1.0)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    principled = nodes.get("Principled BSDF")
    principled.inputs["Base Color"].default_value = (*base_color, 1.0)
    principled.inputs["Roughness"].default_value = max(0.0, min(1.0, roughness))
    specular_socket = principled.inputs.get("Specular IOR Level") or principled.inputs.get("Specular")
    if specular_socket:
        specular_socket.default_value = max(0.0, min(1.0, specular))

    if gradient_top is not None:
        links = material.node_tree.links
        geometry = nodes.new("ShaderNodeNewGeometry")
        separate = nodes.new("ShaderNodeSeparateXYZ")
        map_range = nodes.new("ShaderNodeMapRange")
        map_range.inputs["From Min"].default_value = 0.0
        map_range.inputs["From Max"].default_value = max(0.01, gradient_height)
        ramp = nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.0
        ramp.color_ramp.elements[0].color = (*base_color, 1.0)
        ramp.color_ramp.elements[1].position = 1.0
        ramp.color_ramp.elements[1].color = (*gradient_top, 1.0)
        links.new(geometry.outputs["Position"], separate.inputs["Vector"])
        links.new(separate.outputs["Z"], map_range.inputs["Value"])
        links.new(map_range.outputs["Result"], ramp.inputs["Fac"])
        links.new(ramp.outputs["Color"], principled.inputs["Base Color"])
    return material


def apply_floor_material_profile(material, material_type, base_color):
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    principled = nodes.get("Principled BSDF")
    if material_type == "BRUSHED_METAL":
        principled.inputs["Metallic"].default_value = 0.85
        anisotropic = principled.inputs.get("Anisotropic IOR Level") or principled.inputs.get("Anisotropic")
        if anisotropic:
            anisotropic.default_value = 0.55
    elif material_type == "GLOSSY_ACRYLIC":
        coat = principled.inputs.get("Coat Weight") or principled.inputs.get("Clearcoat")
        if coat:
            coat.default_value = 0.25
        coat_roughness = principled.inputs.get("Coat Roughness") or principled.inputs.get("Clearcoat Roughness")
        if coat_roughness:
            coat_roughness.default_value = 0.12
    elif material_type == "POLISHED_CONCRETE":
        texture = nodes.new("ShaderNodeTexNoise")
        texture.inputs["Scale"].default_value = 55.0
        texture.inputs["Detail"].default_value = 2.0
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.08
        bump.inputs["Distance"].default_value = 0.015
        links.new(texture.outputs["Fac"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], principled.inputs["Normal"])
    elif material_type == "MIRROR":
        # True silver-chrome mirror with razor-sharp reflections.
        mirror_rgb = tuple(max(0.88, min(0.99, c)) for c in base_color)
        principled.inputs["Base Color"].default_value = (*mirror_rgb, 1.0)
        principled.inputs["Metallic"].default_value = 1.0
        principled.inputs["Roughness"].default_value = min(0.008, float(principled.inputs["Roughness"].default_value))
        spec = principled.inputs.get("Specular IOR Level") or principled.inputs.get("Specular")
        if spec:
            spec.default_value = 1.0
        coat = principled.inputs.get("Coat Weight") or principled.inputs.get("Clearcoat")
        if coat:
            coat.default_value = 1.0
        coat_roughness = principled.inputs.get("Coat Roughness") or principled.inputs.get("Clearcoat Roughness")
        if coat_roughness:
            coat_roughness.default_value = 0.0
    elif material_type == "GLASS":
        # Luminous crystal-clear sparkling glass: true 4% Fresnel transparency + crisp light glints + subtle micro-sparkle.
        nodes.clear()
        output = nodes.new("ShaderNodeOutputMaterial")
        glass_bsdf = nodes.new("ShaderNodeBsdfGlass")
        glass_bsdf.inputs["Color"].default_value = (0.96, 0.995, 1.0, 1.0)
        glass_bsdf.inputs["Roughness"].default_value = 0.006
        glass_bsdf.inputs["IOR"].default_value = 1.52

        # Subtle micro-crystal sparkle on the top specular layer without blurring transparency.
        tex_coord = nodes.new("ShaderNodeTexCoord")
        sparkle_noise = nodes.new("ShaderNodeTexNoise")
        sparkle_noise.inputs["Scale"].default_value = 220.0
        sparkle_noise.inputs["Detail"].default_value = 3.0
        sparkle_bump = nodes.new("ShaderNodeBump")
        sparkle_bump.inputs["Strength"].default_value = 0.012
        sparkle_bump.inputs["Distance"].default_value = 0.002
        links.new(tex_coord.outputs["Object"], sparkle_noise.inputs["Vector"])
        links.new(sparkle_noise.outputs["Fac"], sparkle_bump.inputs["Height"])

        glossy_bsdf = nodes.new("ShaderNodeBsdfGlossy")
        glossy_bsdf.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
        glossy_bsdf.inputs["Roughness"].default_value = 0.015
        links.new(sparkle_bump.outputs["Normal"], glossy_bsdf.inputs["Normal"])

        layer_weight = nodes.new("ShaderNodeLayerWeight")
        layer_weight.inputs["Blend"].default_value = 0.08

        sparkle_mix = nodes.new("ShaderNodeMixShader")
        links.new(layer_weight.outputs["Fresnel"], sparkle_mix.inputs["Fac"])
        links.new(glass_bsdf.outputs["BSDF"], sparkle_mix.inputs[1])
        links.new(glossy_bsdf.outputs["BSDF"], sparkle_mix.inputs[2])

        light_path = nodes.new("ShaderNodeLightPath")
        transparent_bsdf = nodes.new("ShaderNodeBsdfTransparent")
        transparent_bsdf.inputs["Color"].default_value = (0.97, 0.995, 1.0, 1.0)

        shadow_mix = nodes.new("ShaderNodeMixShader")
        links.new(light_path.outputs["Is Shadow Ray"], shadow_mix.inputs["Fac"])
        links.new(sparkle_mix.outputs["Shader"], shadow_mix.inputs[1])
        links.new(transparent_bsdf.outputs["BSDF"], shadow_mix.inputs[2])
        links.new(shadow_mix.outputs["Shader"], output.inputs["Surface"])

        volume_abs = nodes.new("ShaderNodeVolumeAbsorption")
        volume_abs.inputs["Color"].default_value = (0.86, 0.98, 0.98, 1.0)
        volume_abs.inputs["Density"].default_value = 0.18
        links.new(volume_abs.outputs["Volume"], output.inputs["Volume"])
    elif material_type == "BRICK":
        apply_brick_material_profile(material, base_color, scale=4.5)
    elif material_type == "WOOD_FLOOR":
        texture = nodes.new("ShaderNodeTexWave")
        texture.wave_type = "BANDS"
        texture.bands_direction = "X"
        texture.inputs["Scale"].default_value = 5.0
        texture.inputs["Distortion"].default_value = 4.0
        ramp = nodes.new("ShaderNodeValToRGB")
        dark = tuple(channel * 0.58 for channel in base_color)
        light = tuple(min(1.0, channel * 1.32 + 0.035) for channel in base_color)
        ramp.color_ramp.elements[0].color = (*dark, 1.0)
        ramp.color_ramp.elements[1].color = (*light, 1.0)
        links.new(texture.outputs["Color"], ramp.inputs["Fac"])
        links.new(ramp.outputs["Color"], principled.inputs["Base Color"])


def apply_brick_material_profile(material, base_color, scale=5.0):
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    principled = nodes.get("Principled BSDF")
    tex_coord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
    brick = nodes.new("ShaderNodeTexBrick")
    brick.offset = 0.5
    brick.inputs["Scale"].default_value = float(scale)
    brick.inputs["Mortar Size"].default_value = 0.022
    brick.inputs["Mortar Smooth"].default_value = 0.15
    brick.inputs["Bias"].default_value = -0.15
    brick.inputs["Brick Width"].default_value = 0.55
    brick.inputs["Row Height"].default_value = 0.22
    color1 = tuple(max(0.0, min(1.0, c)) for c in base_color)
    color2 = tuple(max(0.0, min(1.0, c * 0.68)) for c in base_color)
    mortar = (0.14, 0.13, 0.12, 1.0)
    brick.inputs["Color1"].default_value = (*color1, 1.0)
    brick.inputs["Color2"].default_value = (*color2, 1.0)
    brick.inputs["Mortar"].default_value = mortar

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.35
    bump.inputs["Distance"].default_value = 0.02

    links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])
    links.new(mapping.outputs["Vector"], brick.inputs["Vector"])
    links.new(brick.outputs["Color"], principled.inputs["Base Color"])
    links.new(brick.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], principled.inputs["Normal"])


def is_hdri_active(studio):
    hdri = (studio or {}).get("hdri") or {}
    if not hdri.get("enabled", False):
        return False
    file_path = hdri.get("filePath")
    asset_id = hdri.get("assetId")
    return bool((isinstance(file_path, str) and file_path.strip()) or (isinstance(asset_id, str) and asset_id.strip()))


def add_floor_and_backdrop(studio):
    wall = studio["wall"]
    floor_settings = studio["floor"]
    backdrop_type = str(studio.get("backdropType", "CYCLORAMA")).upper()
    hdri_active = is_hdri_active(studio)
    distance = max(1.5, min(8.0, float(wall.get("distanceFromCenter", 3.5))))
    radius = max(0.1, min(3.0, float(wall.get("curvatureRadius", 1.2))))
    base_color = hex_to_linear_rgb(wall.get("colorHex", "#E6E8EC"))
    floor_color = hex_to_linear_rgb(floor_settings.get("colorHex", wall.get("colorHex", "#E6E8EC")))
    top_color = (
        hex_to_linear_rgb(wall.get("gradientTopHex", wall.get("colorHex", "#E6E8EC")))
        if wall.get("gradientEnabled", False)
        else None
    )
    wall_material = create_material(
        "Studio_Backdrop_Material",
        base_color,
        float(wall.get("roughness", 0.85)),
        float(floor_settings.get("specular", 0.35)),
        top_color,
        3.0,
    )
    material_type = str(floor_settings.get("materialType", "MATTE_PAPER")).upper()
    floor_material = create_material(
        "Studio_Floor_Material",
        floor_color,
        float(floor_settings.get("roughness", 0.45)),
        float(floor_settings.get("specular", 0.35)),
    )
    apply_floor_material_profile(floor_material, material_type, floor_color)

    if material_type == "GLASS":
        # Endless flat crystal-clear glass plain with physical slab thickness above a deep dark abyss floor.
        glass_size = 600.0 if backdrop_type in ("FLOOR_ONLY", "FLAT") else 200.0
        bpy.ops.mesh.primitive_plane_add(size=glass_size, location=(0.0, 0.0, -0.0005))
        floor = bpy.context.object
        floor.name = "Studio_Floor"
        solidify = floor.modifiers.new("Glass_Slab_Thickness", "SOLIDIFY")
        solidify.thickness = 0.055
        solidify.offset = -1.0
        floor.data.materials.append(floor_material)

        # Clean luminous icy-pearl sub-floor with a soft radial light pool under the model (no pool/tile pattern).
        base_mat = create_material("Studio_Glass_Base_Material", (0.24, 0.33, 0.44), 0.35, 0.4)
        b_nodes = base_mat.node_tree.nodes
        b_links = base_mat.node_tree.links
        b_principled = b_nodes.get("Principled BSDF")
        b_coord = b_nodes.new("ShaderNodeTexCoord")
        b_grad = b_nodes.new("ShaderNodeTexGradient")
        b_grad.gradient_type = "SPHERICAL"
        b_map = b_nodes.new("ShaderNodeMapping")
        b_map.inputs["Scale"].default_value = (0.16, 0.16, 0.16)
        b_ramp = b_nodes.new("ShaderNodeValToRGB")
        b_ramp.color_ramp.elements[0].position = 0.0
        b_ramp.color_ramp.elements[0].color = (0.12, 0.18, 0.27, 1.0)
        b_ramp.color_ramp.elements[1].position = 1.0
        b_ramp.color_ramp.elements[1].color = (0.62, 0.78, 0.92, 1.0)
        b_links.new(b_coord.outputs["Object"], b_map.inputs["Vector"])
        b_links.new(b_map.outputs["Vector"], b_grad.inputs["Vector"])
        b_links.new(b_grad.outputs["Fac"], b_ramp.inputs["Fac"])
        b_links.new(b_ramp.outputs["Color"], b_principled.inputs["Base Color"])
        bpy.ops.mesh.primitive_plane_add(size=glass_size, location=(0.0, 0.0, -0.18))
        glass_base = bpy.context.object
        glass_base.name = "Studio_Glass_Base"
        glass_base.data.materials.append(base_mat)
    else:
        floor_size = 600.0 if (material_type == "MIRROR" and backdrop_type in ("FLOOR_ONLY", "FLAT")) else 200.0
        bpy.ops.mesh.primitive_plane_add(size=floor_size, location=(0.0, 0.0, -0.0005))
        floor = bpy.context.object
        floor.name = "Studio_Floor"
        floor.data.materials.append(floor_material)
    if bool(floor_settings.get("shadowCatcherOnly", False)) or (hdri_active and material_type not in ("GLASS", "MIRROR")):
        if not hasattr(floor, "is_shadow_catcher"):
            raise RuntimeError("This Blender build does not support Cycles shadow catcher objects.")
        floor.is_shadow_catcher = True

    if hdri_active or backdrop_type in ("FLOOR_ONLY", "FLAT", "SHADOW_CATCHER", "TRANSPARENT_SHADOW"):
        return
    if backdrop_type in ("CORNER", "BRICK_WALL"):
        if backdrop_type == "BRICK_WALL":
            apply_brick_material_profile(wall_material, base_color, scale=5.5)
        create_wall_plane(
            "Studio_Back_Wall",
            (0.0, distance, 3.0),
            (12.0, 6.0),
            wall_material,
            (math.pi / 2.0, 0.0, 0.0),
        )
        create_wall_plane(
            "Studio_Side_Wall",
            (distance, 0.0, 3.0),
            (12.0, 6.0),
            wall_material,
            (math.pi / 2.0, 0.0, math.pi / 2.0),
        )
        return

    width = max(8.0, distance * 3.0)
    height = max(6.0, distance * 2.0)
    steps = 24
    # Keep specialized floors (glass, mirror, wood, etc.) uncovered by starting the cyclorama at the curve base.
    profile = (
        [(distance - radius, 0.0)]
        if material_type != "MATTE_PAPER"
        else [(-distance * 2.0, 0.0), (distance - radius, 0.0)]
    )
    for step in range(1, steps + 1):
        angle = math.pi * 0.5 * step / steps
        y = distance - radius + radius * math.sin(angle)
        z = radius - radius * math.cos(angle)
        profile.append((y, z))
    profile.append((distance, height))
    vertices = []
    for x in (-width, width):
        vertices.extend((x, y, z) for y, z in profile)
    count = len(profile)
    faces = []
    for index in range(count - 1):
        faces.append((index, count + index, count + index + 1, index + 1))
    mesh = bpy.data.meshes.new("Studio_Cyclorama_Mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(wall_material)
    mesh.update()
    obj = bpy.data.objects.new("Studio_Cyclorama", mesh)
    bpy.context.scene.collection.objects.link(obj)
    if backdrop_type in ("PEDESTAL", "ARCH_PEDESTAL"):
        create_arch_frame(distance, base_color)
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=96,
            radius=0.48,
            depth=0.60,
            location=(0.0, 0.0, -0.30),
        )
        pedestal = bpy.context.object
        pedestal.name = "Studio_Pedestal"
        pedestal.data.materials.append(floor_material)
        bevel = pedestal.modifiers.new("Pedestal_Edges", "BEVEL")
        bevel.width = 0.025
        bevel.segments = 3


def create_arch_frame(backdrop_distance, base_color):
    outer_radius = 1.8
    inner_radius = 1.52
    spring_height = 2.4
    base_height = 0.08
    segments = 32
    vertices = []
    faces = []

    for index in range(segments + 1):
        angle = math.pi * index / segments
        x_outer = outer_radius * math.cos(angle)
        z_outer = spring_height + outer_radius * math.sin(angle)
        x_inner = inner_radius * math.cos(angle)
        z_inner = spring_height + inner_radius * math.sin(angle)
        vertices.extend(
            (
                (x_outer, backdrop_distance - 0.02, z_outer),
                (x_inner, backdrop_distance - 0.02, z_inner),
            )
        )
    for index in range(segments):
        first = index * 2
        faces.append((first, first + 2, first + 3, first + 1))

    for outer_x, inner_x, reverse in (
        (outer_radius, inner_radius, False),
        (-outer_radius, -inner_radius, True),
    ):
        base = len(vertices)
        vertices.extend(
            (
                (outer_x, backdrop_distance - 0.02, base_height),
                (outer_x, backdrop_distance - 0.02, spring_height),
                (inner_x, backdrop_distance - 0.02, spring_height),
                (inner_x, backdrop_distance - 0.02, base_height),
            )
        )
        face = (base, base + 1, base + 2, base + 3)
        faces.append(tuple(reversed(face)) if reverse else face)

    material_color = tuple(min(1.0, channel * 1.18 + 0.025) for channel in base_color)
    material = create_material("Gallery_Arch_Material", material_color, 0.68, 0.3)
    mesh = bpy.data.meshes.new("Gallery_Arch_Mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(material)
    mesh.update()
    arch = bpy.data.objects.new("Gallery_Arch", mesh)
    bpy.context.scene.collection.objects.link(arch)


def create_wall_plane(name, location, size, material, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=location, rotation=rotation)
    wall = bpy.context.object
    wall.name = name
    wall.scale = (size[0], size[1], 1.0)
    wall.data.materials.append(material)


def aim_at(obj, target):
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def create_light(light_settings, target):
    name = str(light_settings.get("id", "Studio_Light"))
    shape = str(light_settings.get("shape", "RECTANGLE")).upper()
    azimuth = math.radians(float(light_settings.get("azimuthDeg", 40.0)))
    elevation = math.radians(float(light_settings.get("elevationDeg", 38.0)))
    distance = float(light_settings.get("distance", 2.8))
    horizontal = distance * math.cos(elevation)
    location = (
        target.x + horizontal * math.sin(azimuth),
        target.y - horizontal * math.cos(azimuth),
        target.z + distance * math.sin(elevation),
    )
    if shape == "SPOT":
        light_type = "SPOT"
    else:
        light_type = "AREA"
    light_data = bpy.data.lights.new(name=name, type=light_type)
    light_data.energy = float(light_settings.get("powerWatts", 180.0))
    if str(light_settings.get("colorMode", "KELVIN")).upper() == "KELVIN":
        light_data.color = color_temperature_rgb(light_settings.get("kelvin", 5500))
    else:
        light_data.color = hex_to_linear_rgb(light_settings.get("colorHex", "#FFFFFF"))

    if light_type == "AREA":
        if shape == "DISK":
            light_data.shape = "DISK"
            light_data.size = float(light_settings.get("sizeX", 1.0))
        elif abs(float(light_settings.get("sizeX", 1.0)) - float(light_settings.get("sizeY", 1.0))) < 1e-6:
            light_data.shape = "SQUARE"
            light_data.size = float(light_settings.get("sizeX", 1.0))
        else:
            light_data.shape = "RECTANGLE"
            light_data.size = float(light_settings.get("sizeX", 1.0))
            light_data.size_y = float(light_settings.get("sizeY", 1.0))
    else:
        light_data.spot_size = math.radians(float(light_settings.get("spreadDeg", 80.0)))
        light_data.spot_blend = 0.25

    light = bpy.data.objects.new(name, light_data)
    bpy.context.scene.collection.objects.link(light)
    light.location = location
    aim_at(light, target)
    return light


def setup_camera(scene, camera_settings, bounds):
    width = scene.render.resolution_x
    height = scene.render.resolution_y
    focal_length = float(camera_settings.get("focalLengthMm", 65.0))
    sensor_width = 36.0
    sensor_height = sensor_width * height / width
    fov_horizontal = 2.0 * math.atan(sensor_width / (2.0 * focal_length))
    fov_vertical = 2.0 * math.atan(sensor_height / (2.0 * focal_length))
    fov_min = min(fov_horizontal, fov_vertical)
    distance = max(bounds["radius"], 0.05) / math.sin(fov_min / 2.0) * 1.25
    azimuth = math.radians(35.0)
    elevation = math.radians(18.0)
    center = bounds["center"]
    camera_data = bpy.data.cameras.new("Studio_Camera")
    camera_data.lens = focal_length
    camera_data.sensor_fit = "HORIZONTAL"
    camera_data.sensor_width = sensor_width
    camera_data.dof.use_dof = bool(camera_settings.get("dofEnabled", False))
    camera_data.dof.aperture_fstop = float(camera_settings.get("fStop", 2.8))
    camera = bpy.data.objects.new("Studio_Camera", camera_data)
    scene.collection.objects.link(camera)
    requested_position = camera_settings.get("position", [0.0, 0.0, 0.0])
    requested_target = camera_settings.get("target", [0.0, 0.0, 0.0])
    if len(requested_position) == 3 and any(abs(float(value)) > 1e-8 for value in requested_position):
        target = Vector(requested_target)
        camera.location = Vector(requested_position)
        requested_rotation = camera_settings.get("rotation")
        if requested_rotation is None:
            aim_at(camera, target)
        else:
            three_rotation = Quaternion((
                float(requested_rotation[3]),
                float(requested_rotation[0]),
                float(requested_rotation[1]),
                float(requested_rotation[2]),
            )).normalized()
            y_up_to_z_up = Quaternion((math.sqrt(0.5), math.sqrt(0.5), 0.0, 0.0))
            camera.rotation_mode = "QUATERNION"
            camera.rotation_quaternion = (y_up_to_z_up @ three_rotation).normalized()
    else:
        target = center
        camera.location = (
            center.x + distance * math.cos(elevation) * math.sin(azimuth),
            center.y - distance * math.cos(elevation) * math.cos(azimuth),
            center.z + distance * math.sin(elevation),
        )
    aim_at(camera, target)
    camera_data.dof.focus_distance = (target - camera.location).length
    scene.camera = camera


def setup_world(scene, hdri, studio=None):
    world = scene.world
    if world is None:
        world = bpy.data.worlds.new("Studio_World")
        scene.world = world
    world.use_nodes = True
    world.node_tree.nodes.clear()
    background = world.node_tree.nodes.new("ShaderNodeBackground")
    output = world.node_tree.nodes.new("ShaderNodeOutputWorld")
    world.node_tree.links.new(background.outputs["Background"], output.inputs["Surface"])
    if hdri.get("enabled", False):
        hdri_file = hdri.get("filePath")
        if isinstance(hdri_file, str) and hdri_file.strip() and os.path.isfile(hdri_file):
            asset_path = hdri_file
        else:
            asset_id = str(hdri.get("assetId", ""))
            workspace_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
            candidates = [
                os.path.join(workspace_root, "engine", "assets", "hdri", asset_id + ".exr"),
                os.path.join(workspace_root, "engine", "assets", "hdri", asset_id + ".hdr"),
            ]
            asset_path = next((path for path in candidates if os.path.isfile(path)), None)
            if asset_path is None:
                raise FileNotFoundError("Requested HDRI asset was not found: %s" % asset_id)
        environment = world.node_tree.nodes.new("ShaderNodeTexEnvironment")
        environment.image = bpy.data.images.load(asset_path, check_existing=False)
        texcoord = world.node_tree.nodes.new("ShaderNodeTexCoord")
        mapping = world.node_tree.nodes.new("ShaderNodeMapping")
        mapping.inputs["Rotation"].default_value[2] = math.radians(float(hdri.get("rotationDeg", 0.0)))
        links = world.node_tree.links
        links.new(texcoord.outputs["Generated"], mapping.inputs["Vector"])
        links.new(mapping.outputs["Vector"], environment.inputs["Vector"])
        links.new(environment.outputs["Color"], background.inputs["Color"])
        background.inputs["Strength"].default_value = float(hdri.get("strength", 1.0))
    else:
        backdrop_type = str((studio or {}).get("backdropType", "")).upper()
        floor_type = str((studio or {}).get("floor", {}).get("materialType", "")).upper()
        if backdrop_type in ("FLOOR_ONLY", "FLAT") or floor_type in ("MIRROR", "GLASS"):
            wall = (studio or {}).get("wall", {})
            horizon_rgb = hex_to_linear_rgb(wall.get("colorHex", "#263040"))
            zenith_rgb = hex_to_linear_rgb(wall.get("gradientTopHex", "#0E121A"))
            nodes = world.node_tree.nodes
            links = world.node_tree.links
            texcoord = nodes.new("ShaderNodeTexCoord")
            sep = nodes.new("ShaderNodeSeparateXYZ")
            ramp = nodes.new("ShaderNodeValToRGB")
            ramp.color_ramp.elements[0].position = 0.0
            ramp.color_ramp.elements[0].color = (*horizon_rgb, 1.0)
            mid = ramp.color_ramp.elements.new(0.18)
            mid.color = (
                min(1.0, horizon_rgb[0] * 1.45 + 0.04),
                min(1.0, horizon_rgb[1] * 1.45 + 0.05),
                min(1.0, horizon_rgb[2] * 1.5 + 0.06),
                1.0,
            )
            ramp.color_ramp.elements[-1].position = 0.65
            ramp.color_ramp.elements[-1].color = (*zenith_rgb, 1.0)
            links.new(texcoord.outputs["Generated"], sep.inputs["Vector"])
            links.new(sep.outputs["Z"], ramp.inputs["Fac"])
            links.new(ramp.outputs["Color"], background.inputs["Color"])
            background.inputs["Strength"].default_value = max(0.55, float(hdri.get("strength", 0.55)))
        else:
            background.inputs["Color"].default_value = (0.16, 0.18, 0.22, 1.0)
            background.inputs["Strength"].default_value = 0.35


def clear_generated_objects():
    cached = set()
    for entry in CACHED_MODELS:
        cached.update(entry["objects"])
        if entry.get("inner_root"):
            cached.add(entry["inner_root"])
        if entry.get("outer_root"):
            cached.add(entry["outer_root"])
    for obj in list(bpy.data.objects):
        if obj not in cached:
            bpy.data.objects.remove(obj, do_unlink=True)


def setup_scene(payload, bounds, analysis):
    scene = bpy.context.scene
    clear_generated_objects()
    studio = payload["studio"]
    engine = payload["renderEngine"]
    output = payload["output"]
    transparent = bool(output.get("transparentBackground", False))

    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.debug_bvh_layout = "EMBREE"
    scene.render.use_persistent_data = True
    scene.render.use_lock_interface = True
    scene.render.use_simplify = True
    scene.cycles.texture_limit_render = "2048"
    requested_samples = int(engine.get("samples", 20))
    scene.cycles.samples = min(16, requested_samples) if analysis["isHighPoly"] else requested_samples
    scene.cycles.use_adaptive_sampling = True
    # Check time_limit after every sample instead of batching 4+ samples on heavy scenes.
    scene.cycles.adaptive_min_samples = 1
    scene.cycles.adaptive_threshold = max(0.035, float(engine.get("adaptiveThreshold", 0.04)))
    scene.cycles.time_limit = min(
        RENDER_TIME_LIMIT_SECONDS,
        float(engine.get("maxTimeBudgetSec", 12.0)),
    )
    hdri_active = is_hdri_active(studio)
    floor_material_type = str(studio.get("floor", {}).get("materialType", "")).upper()
    needs_optical_bounces = analysis["isTransparent"] or floor_material_type in ("GLASS", "MIRROR")
    requested_bounces = int(engine.get("maxBounces", 3))
    scene.cycles.max_bounces = max(8, requested_bounces) if floor_material_type == "GLASS" else (max(5, requested_bounces) if needs_optical_bounces else min(3, requested_bounces))
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 5 if floor_material_type in ("GLASS", "MIRROR") else (3 if analysis["isTransparent"] else 2)
    scene.cycles.transmission_bounces = 8 if floor_material_type == "GLASS" else (4 if analysis["isTransparent"] else 2)
    scene.cycles.transparent_max_bounces = 8 if needs_optical_bounces else 4
    scene.cycles.volume_bounces = 0
    # Blender 4.x exposes the legacy filter_glossy threshold as blur_glossy.
    scene.cycles.blur_glossy = 0.0 if floor_material_type in ("GLASS", "MIRROR") else (1.0 if analysis["isTransparent"] else 0.0)
    scene.cycles.caustics_reflective = False
    scene.cycles.caustics_refractive = False
    scene.cycles.sample_clamp_direct = 20.0 if (hdri_active or floor_material_type in ("GLASS", "MIRROR")) else 10.0
    scene.cycles.sample_clamp_indirect = 8.0 if (hdri_active or floor_material_type in ("GLASS", "MIRROR")) else 4.0
    scene.cycles.light_sampling_threshold = 0.01
    scene.cycles.use_light_tree = False
    scene.cycles.use_denoising = bool(engine.get("useDenoise", True))
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.denoising_input_passes = "RGB"
    scene.cycles.denoising_prefilter = "FAST"
    scene.render.threads_mode = "FIXED"
    scene.render.threads = max(1, os.cpu_count() or 2)

    view_layer = scene.view_layers[0]
    view_layer.use_pass_normal = False
    view_layer.use_pass_diffuse_color = False
    view_layer.cycles.denoising_store_passes = False
    color_management = engine.get("colorManagement", {})
    view_transform = color_management.get("viewTransform", "AgX")
    scene.view_settings.view_transform = view_transform
    look = color_management.get("look", "AgX - Punchy")
    try:
        scene.view_settings.look = look
    except TypeError as error:
        raise ValueError("Unsupported Blender color-management look: %s" % look) from error
    scene.view_settings.exposure = float(color_management.get("exposure", 0.15))
    scene.render.resolution_x = output["width"]
    scene.render.resolution_y = output["height"]
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 5
    scene.render.film_transparent = transparent
    scene.render.filepath = output["filePath"]

    add_floor_and_backdrop(studio)
    if not hdri_active:
        for light in payload.get("lights", []):
            if light.get("enabled", True):
                light_object = create_light(light, bounds["center"])
                if studio.get("presetId") == "warm_daylight" and light.get("id") == "sun_spot":
                    create_window_blinds_gobo(light_object, bounds["center"])
    setup_world(scene, studio["hdri"], studio)
    setup_camera(scene, payload["camera"], bounds)

    if studio.get("backdropType", "").upper() in ("SHADOW_CATCHER", "TRANSPARENT_SHADOW"):
        scene.render.film_transparent = True
        scene.render.image_settings.color_mode = "RGBA"
    os.makedirs(os.path.dirname(output["filePath"]), exist_ok=True)

def create_window_blinds_gobo(light, target):
    direction = (Vector(target) - light.location).normalized()
    right = direction.cross(Vector((0.0, 0.0, 1.0)))
    if right.length < 1e-6:
        right = direction.cross(Vector((1.0, 0.0, 0.0)))
    right.normalize()
    up = right.cross(direction).normalized()
    center = light.location + direction * ((Vector(target) - light.location).length * 0.55)
    vertices = []
    faces = []
    for slat in range(5):
        offset = (slat - 2) * 0.28
        start = len(vertices)
        for depth in (-0.015, 0.015):
            for vertical in (-0.035, 0.035):
                for horizontal in (-0.9, 0.9):
                    point = center + right * horizontal + up * (offset + vertical) + direction * depth
                    vertices.append(tuple(point))
        faces.extend(
            (
                (start, start + 1, start + 3, start + 2),
                (start + 4, start + 6, start + 7, start + 5),
                (start, start + 4, start + 5, start + 1),
                (start + 2, start + 3, start + 7, start + 6),
                (start, start + 2, start + 6, start + 4),
                (start + 1, start + 5, start + 7, start + 3),
            )
        )
    mesh = bpy.data.meshes.new("Sunlight_Window_Blinds_Gobo_Mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    gobo = bpy.data.objects.new("Sunlight_Window_Blinds_Gobo", mesh)
    bpy.context.scene.collection.objects.link(gobo)
    if hasattr(gobo, "visible_camera"):
        gobo.visible_camera = False


def _parse_blender_duration(text):
    parts = text.split(":")
    try:
        if len(parts) == 2:
            return int(parts[0]) * 60.0 + float(parts[1])
        if len(parts) == 3:
            return int(parts[0]) * 3600.0 + int(parts[1]) * 60.0 + float(parts[2])
    except ValueError:
        return None
    return None


def _reset_render_progress_locked(job_id, stage="모델 불러오는 중", is_animation=False, total_frames=0):
    RENDER_PROGRESS["jobId"] = job_id
    RENDER_PROGRESS["startedAt"] = time.monotonic()
    RENDER_PROGRESS["blenderTimeSeconds"] = None
    RENDER_PROGRESS["remainingSeconds"] = None
    RENDER_PROGRESS["remainingRecordedAt"] = 0.0
    RENDER_PROGRESS["timeLimitSeconds"] = None
    RENDER_PROGRESS["sampleCurrent"] = 0
    RENDER_PROGRESS["sampleTotal"] = 0
    RENDER_PROGRESS["stage"] = stage
    RENDER_PROGRESS["phase"] = "preparing"
    RENDER_PROGRESS["lastPercent"] = 0.0
    RENDER_PROGRESS["isAnimation"] = bool(is_animation)
    RENDER_PROGRESS["completedFrames"] = 0
    RENDER_PROGRESS["totalFrames"] = int(total_frames)
    RENDER_PROGRESS["currentFrame"] = 0
    RENDER_PROGRESS["currentFrameNumber"] = 0
    RENDER_PROGRESS["latestFramePath"] = None
    RENDER_PROGRESS["estimatedFrameSeconds"] = 0.0
    RENDER_PROGRESS["warmFrameSeconds"] = 0.0
    RENDER_PROGRESS["warmFrameCount"] = 0
    RENDER_PROGRESS["frameStartedAt"] = 0.0


def _reset_render_progress(job_id, stage="모델 불러오는 중", is_animation=False, total_frames=0):
    with STATUS_LOCK:
        if RENDER_PROGRESS["jobId"] != job_id:
            _reset_render_progress_locked(job_id, stage, is_animation=is_animation, total_frames=total_frames)
        else:
            RENDER_PROGRESS["stage"] = stage
            if is_animation:
                RENDER_PROGRESS["isAnimation"] = True
                RENDER_PROGRESS["totalFrames"] = int(total_frames)


def _set_render_stage(stage, time_limit_seconds=None):
    with STATUS_LOCK:
        RENDER_PROGRESS["stage"] = stage
        if time_limit_seconds is not None:
            RENDER_PROGRESS["timeLimitSeconds"] = float(time_limit_seconds)


def _on_render_stats(*args):
    text = str(args[0]) if args else ""
    if not text:
        return
    with STATUS_LOCK:
        if ACTIVE_JOB_ID is None:
            return
        time_match = _TIME_RE.search(text)
        if time_match:
            parsed_time = _parse_blender_duration(time_match.group(1))
            if parsed_time is not None:
                RENDER_PROGRESS["blenderTimeSeconds"] = parsed_time
        remaining_match = _REMAINING_RE.search(text)
        if remaining_match:
            parsed_remaining = _parse_blender_duration(remaining_match.group(1))
            if parsed_remaining is not None:
                RENDER_PROGRESS["remainingSeconds"] = parsed_remaining
                RENDER_PROGRESS["remainingRecordedAt"] = time.monotonic()
        sample_match = _SAMPLE_RE.search(text)
        is_anim = RENDER_PROGRESS["isAnimation"]
        frame_prefix = (
            f"프레임 {RENDER_PROGRESS['currentFrame']}/{RENDER_PROGRESS['totalFrames']} · "
            if is_anim and RENDER_PROGRESS["totalFrames"] > 0 and RENDER_PROGRESS["currentFrame"] > 0
            else ""
        )
        if sample_match:
            RENDER_PROGRESS["sampleCurrent"] = int(sample_match.group(1))
            RENDER_PROGRESS["sampleTotal"] = int(sample_match.group(2))
            RENDER_PROGRESS["phase"] = "rendering"
            RENDER_PROGRESS["stage"] = f"{frame_prefix}Cycles CPU 렌더링 중"
        elif "Denois" in text:
            RENDER_PROGRESS["phase"] = "denoising"
            RENDER_PROGRESS["stage"] = f"{frame_prefix}디노이징 중"
        elif "Finished" in text:
            RENDER_PROGRESS["phase"] = "finished"
            RENDER_PROGRESS["stage"] = f"{frame_prefix}이미지 저장 중"
        elif any(key in text for key in ("Updating", "Synchronizing", "Initializing", "Loading")):
            RENDER_PROGRESS["phase"] = "preparing"
            RENDER_PROGRESS["stage"] = f"{frame_prefix}씬 준비 중"


def get_render_progress():
    with STATUS_LOCK:
        now = time.monotonic()
        active_job_id = ACTIVE_JOB_ID
        started_at = RENDER_PROGRESS["startedAt"]
        elapsed = max(0.0, now - started_at) if active_job_id and started_at > 0 else 0.0
        blender_time = RENDER_PROGRESS["blenderTimeSeconds"]
        raw_remaining = RENDER_PROGRESS["remainingSeconds"]
        remaining_recorded_at = RENDER_PROGRESS["remainingRecordedAt"]
        time_limit = RENDER_PROGRESS["timeLimitSeconds"]
        sample_current = RENDER_PROGRESS["sampleCurrent"]
        sample_total = RENDER_PROGRESS["sampleTotal"]
        phase = RENDER_PROGRESS["phase"]
        stage = RENDER_PROGRESS["stage"]
        is_anim = RENDER_PROGRESS["isAnimation"]
        completed_frames = RENDER_PROGRESS["completedFrames"]
        total_frames = RENDER_PROGRESS["totalFrames"]
        current_frame = RENDER_PROGRESS["currentFrame"]
        current_frame_number = RENDER_PROGRESS["currentFrameNumber"]
        latest_frame_path = RENDER_PROGRESS["latestFramePath"]

        if not active_job_id:
            return {
                "activeJobId": None,
                "elapsedSeconds": 0.0,
                "remainingSeconds": None,
                "estimatedTotalSeconds": None,
                "progressPercent": 0.0,
                "sampleCurrent": 0,
                "sampleTotal": 0,
                "stage": "대기 중",
                "isAnimation": False,
                "completedFrames": 0,
                "totalFrames": 0,
                "currentFrame": 0,
                "currentFrameNumber": 0,
                "latestFramePath": None,
            }

        if is_anim and total_frames > 0:
            est_frame = max(0.5, RENDER_PROGRESS["estimatedFrameSeconds"])
            warm_frame = max(0.4, RENDER_PROGRESS["warmFrameSeconds"] or (est_frame * 0.75))
            frame_started_at = RENDER_PROGRESS["frameStartedAt"]
            frame_elapsed = max(0.0, now - frame_started_at) if frame_started_at > 0 else 0.0
            active_frame_target = est_frame if completed_frames == 0 else warm_frame

            if phase == "encoding":
                percent = 99.0
                remaining = 0.5
            elif completed_frames >= total_frames:
                percent = 99.0
                remaining = 0.0
            else:
                if raw_remaining is not None and phase == "rendering":
                    since_sample = max(0.0, now - remaining_recorded_at) if remaining_recorded_at > 0 else 0.0
                    cur_rem = max(0.0, raw_remaining - since_sample)
                    if time_limit is not None and time_limit > 0 and blender_time is not None:
                        cur_rem = min(cur_rem, max(0.0, time_limit - (blender_time + since_sample)))
                    cur_total = max(0.1, frame_elapsed + cur_rem)
                    cur_frac = min(0.95, max(0.0, frame_elapsed / cur_total))
                elif phase in ("denoising", "finished"):
                    cur_rem = 1.0
                    cur_frac = 0.95
                else:
                    cur_rem = max(0.5, active_frame_target - frame_elapsed)
                    cur_frac = min(0.9, max(0.0, frame_elapsed / max(0.5, active_frame_target)))

                future_frames = max(0, total_frames - completed_frames - 1)
                remaining = cur_rem + future_frames * warm_frame
                percent = min(99.0, max(RENDER_PROGRESS["lastPercent"], ((completed_frames + cur_frac) / total_frames) * 100.0))

            estimated_total = elapsed + remaining
            RENDER_PROGRESS["lastPercent"] = percent
            return {
                "activeJobId": active_job_id,
                "elapsedSeconds": round(elapsed, 2),
                "remainingSeconds": round(remaining, 2),
                "estimatedTotalSeconds": round(estimated_total, 2),
                "progressPercent": round(percent, 1),
                "sampleCurrent": sample_current,
                "sampleTotal": sample_total,
                "stage": stage,
                "isAnimation": True,
                "completedFrames": completed_frames,
                "totalFrames": total_frames,
                "currentFrame": current_frame,
                "currentFrameNumber": current_frame_number,
                "latestFramePath": latest_frame_path,
            }

        remaining = None
        if phase in ("denoising", "finished"):
            remaining = 0.0
        elif raw_remaining is not None:
            since_sample = max(0.0, now - remaining_recorded_at) if remaining_recorded_at > 0 else 0.0
            remaining = max(0.0, raw_remaining - since_sample)
            if time_limit is not None and time_limit > 0 and blender_time is not None:
                remaining = min(remaining, max(0.0, time_limit - (blender_time + since_sample)))

        estimated_total = (elapsed + remaining) if remaining is not None else None
        if phase == "finished":
            percent = 99.0
        elif phase == "denoising":
            percent = max(RENDER_PROGRESS["lastPercent"], 95.0)
        elif estimated_total is not None and estimated_total > 0:
            percent = min(99.0, max(RENDER_PROGRESS["lastPercent"], (elapsed / estimated_total) * 100.0))
        elif sample_total > 0 and sample_current > 0:
            percent = min(99.0, max(RENDER_PROGRESS["lastPercent"], (sample_current / sample_total) * 100.0))
        else:
            percent = 0.0
        RENDER_PROGRESS["lastPercent"] = percent

        return {
            "activeJobId": active_job_id,
            "elapsedSeconds": round(elapsed, 2),
            "remainingSeconds": round(remaining, 2) if remaining is not None else None,
            "estimatedTotalSeconds": round(estimated_total, 2) if estimated_total is not None else None,
            "progressPercent": round(percent, 1),
            "sampleCurrent": sample_current,
            "sampleTotal": sample_total,
            "stage": stage,
            "isAnimation": False,
            "completedFrames": 0,
            "totalFrames": 0,
            "currentFrame": 0,
            "currentFrameNumber": 0,
            "latestFramePath": None,
        }


def import_model_file(filepath, extension):
    if extension in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=filepath)
    elif extension == ".fbx":
        bpy.ops.import_scene.fbx(filepath=filepath)
    elif extension == ".obj":
        if hasattr(bpy.ops.wm, "obj_import"):
            bpy.ops.wm.obj_import(filepath=filepath)
        else:
            bpy.ops.import_scene.obj(filepath=filepath)
    elif extension == ".stl":
        if hasattr(bpy.ops.wm, "stl_import"):
            bpy.ops.wm.stl_import(filepath=filepath)
        else:
            bpy.ops.import_mesh.stl(filepath=filepath)
    elif extension == ".ply":
        if hasattr(bpy.ops.wm, "ply_import"):
            bpy.ops.wm.ply_import(filepath=filepath)
        else:
            bpy.ops.import_mesh.ply(filepath=filepath)
    elif extension == ".dae":
        bpy.ops.wm.collada_import(filepath=filepath)
    elif extension == ".abc":
        bpy.ops.wm.alembic_import(filepath=filepath)
    elif extension in (".usd", ".usda", ".usdc", ".usdz"):
        bpy.ops.wm.usd_import(filepath=filepath)
    elif extension == ".blend":
        with bpy.data.libraries.load(filepath, link=False) as (data_from, data_to):
            data_to.objects = list(data_from.objects)
        collection = bpy.context.scene.collection
        for obj in data_to.objects:
            if obj is not None and obj.name not in collection.objects:
                collection.objects.link(obj)
    else:
        raise ValueError("Unsupported 3D model format: %s" % extension)


def convert_job(payload):
    source_path = payload.get("sourcePath")
    output_path = payload.get("outputGlbPath")
    if not isinstance(source_path, str) or not os.path.isfile(source_path):
        raise FileNotFoundError("Source 3D model file was not found.")
    if not isinstance(output_path, str) or not output_path.lower().endswith(".glb"):
        raise ValueError("outputGlbPath must end with .glb.")

    extension = os.path.splitext(source_path)[1].lower()
    if extension not in SUPPORTED_MODEL_EXTENSIONS:
        raise ValueError("Unsupported 3D model format: %s" % extension)

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    remove_cached_model()
    clear_generated_objects()

    imported_objects = []
    imported_collections = []
    scene_meta = None
    try:
        if extension == ".blend":
            imported_objects, imported_collections, scene_meta = append_blend_models_isolated(
                source_path,
                "Studio10_ConvertCollection",
            )
        else:
            objects_before = set(bpy.data.objects)
            collections_before = set(bpy.data.collections)
            import_model_file(source_path, extension)
            imported_objects = [obj for obj in bpy.data.objects if obj not in objects_before]
            imported_collections = [collection for collection in bpy.data.collections if collection not in collections_before]

        meshes = [obj for obj in imported_objects if obj.type == "MESH"]
        if not meshes:
            raise ValueError("The selected 3D file did not contain any renderable mesh objects.")

        if extension == ".obj":
            _apply_missing_obj_mtl_textures(source_path, imported_objects)
        resolve_and_pack_textures(source_path, imported_objects)
        ensure_gltf_exportable_materials(imported_objects)

        animation_meta = scan_animation_metadata(imported_objects, scene_meta)
        if animation_meta.get("hasAnimation"):
            bpy.context.scene.frame_start = int(animation_meta["startFrame"])
            bpy.context.scene.frame_end = int(animation_meta["endFrame"])
            bpy.context.scene.render.fps = int(animation_meta["fps"])
            bpy.context.scene.frame_set(int(animation_meta["startFrame"]))

        bpy.ops.object.select_all(action="DESELECT")
        view_layer_objects = set(bpy.context.view_layer.objects)
        for obj in imported_objects:
            if obj in view_layer_objects:
                obj.select_set(True)

        bpy.ops.export_scene.gltf(
            filepath=output_path,
            export_format="GLB",
            use_selection=True,
            export_animations=True,
            export_materials="EXPORT",
            export_image_format="AUTO",
            export_texcoords=True,
            export_normals=True,
            export_attributes=True,
        )
        if not os.path.isfile(output_path):
            raise RuntimeError("Blender completed conversion without producing the GLB file.")
        return {
            "glbPath": output_path,
            "sourceFormat": extension.lstrip(".").upper(),
            "animation": animation_meta,
        }
    finally:
        for obj in imported_objects:
            if obj.name in bpy.data.objects:
                bpy.data.objects.remove(obj, do_unlink=True)
        for collection in imported_collections:
            if collection.name in bpy.data.collections and not collection.objects and not collection.children:
                bpy.data.collections.remove(collection)
        bpy.data.orphans_purge(do_recursive=True)


def inspect_job(payload):
    source_path = payload.get("sourcePath")
    if not isinstance(source_path, str) or not os.path.isfile(source_path):
        raise FileNotFoundError("Source 3D model file was not found.")
    extension = os.path.splitext(source_path)[1].lower()
    if extension not in (".glb", ".blend"):
        raise ValueError("Inspect only supports .glb or .blend files.")

    remove_cached_model()
    clear_generated_objects()
    imported_objects = []
    imported_collections = []
    scene_meta = None
    try:
        if extension == ".blend":
            imported_objects, imported_collections, scene_meta = append_blend_models_isolated(
                source_path,
                "Studio10_InspectCollection",
            )
        else:
            objects_before = set(bpy.data.objects)
            collections_before = set(bpy.data.collections)
            bpy.ops.import_scene.gltf(filepath=source_path)
            imported_objects = [obj for obj in bpy.data.objects if obj not in objects_before]
            imported_collections = [collection for collection in bpy.data.collections if collection not in collections_before]

        animation_meta = scan_animation_metadata(imported_objects, scene_meta)
        return {"animation": animation_meta}
    finally:
        for obj in imported_objects:
            if obj.name in bpy.data.objects:
                bpy.data.objects.remove(obj, do_unlink=True)
        for collection in imported_collections:
            if collection.name in bpy.data.collections and not collection.objects and not collection.children:
                bpy.data.collections.remove(collection)
        bpy.data.orphans_purge(do_recursive=True)


def estimate_single_frame_seconds(analysis, output, time_limit):
    pixels = max(1, int(output["width"]) * int(output["height"]))
    pixel_scale = pixels / float(1920 * 1080)
    triangles = max(1, int((analysis or {}).get("triangleCount", 50000)))
    poly_factor = min(2.0, max(0.45, 0.55 + math.log10(max(1000, triangles) / 1000.0) * 0.45))
    est_trace = min(float(time_limit), max(0.8, float(time_limit) * 0.85 * poly_factor * math.sqrt(pixel_scale)))
    est_denoise_io = max(0.6, 4.5 * pixel_scale)
    return est_trace + est_denoise_io


def encode_png_sequence_to_mp4(frame_paths, mp4_path, width, height, fps):
    if not frame_paths:
        raise ValueError("No rendered PNG frames are available for MP4 encoding.")
    os.makedirs(os.path.dirname(mp4_path), exist_ok=True)
    vse_scene = bpy.data.scenes.new("Studio10_VSE_Encode")
    try:
        vse_scene.render.resolution_x = int(width)
        vse_scene.render.resolution_y = int(height)
        vse_scene.render.resolution_percentage = 100
        vse_scene.render.fps = max(1, int(fps))
        vse_scene.render.fps_base = 1.0
        vse_scene.frame_start = 1
        vse_scene.frame_end = len(frame_paths)
        vse_scene.render.use_sequencer = True
        vse_scene.render.use_compositing = False
        vse_scene.render.image_settings.file_format = "FFMPEG"
        vse_scene.render.image_settings.color_mode = "RGB"
        vse_scene.render.ffmpeg.format = "MPEG4"
        vse_scene.render.ffmpeg.codec = "H264"
        vse_scene.render.ffmpeg.constant_rate_factor = "HIGH"
        vse_scene.render.ffmpeg.ffmpeg_preset = "GOOD"
        vse_scene.render.ffmpeg.gopsize = max(1, int(fps))
        vse_scene.render.ffmpeg.audio_codec = "NONE"
        vse_scene.view_settings.view_transform = "Standard"
        vse_scene.view_settings.look = "None"
        vse_scene.view_settings.exposure = 0.0
        vse_scene.render.filepath = mp4_path
        vse_scene.sequence_editor_create()
        strip = vse_scene.sequence_editor.sequences.new_image(
            "Studio10_Frames",
            frame_paths[0],
            1,
            1,
        )
        for path in frame_paths[1:]:
            strip.elements.append(os.path.basename(path))
        with bpy.context.temp_override(scene=vse_scene):
            bpy.ops.render.render(animation=True)
        if not os.path.isfile(mp4_path):
            raise RuntimeError("Blender FFMPEG did not produce the requested MP4 file.")
    finally:
        if vse_scene.name in bpy.data.scenes:
            bpy.data.scenes.remove(vse_scene, do_unlink=True)


def validate_animation_payload(payload):
    validate_request(payload)
    anim = required_object(payload, "animation")
    start_frame = anim.get("startFrame", 1)
    end_frame = anim.get("endFrame", 1)
    frame_step = anim.get("frameStep", 1)
    fps = anim.get("fps", 24)
    if any(isinstance(v, bool) or not isinstance(v, int) for v in (start_frame, end_frame, frame_step, fps)):
        raise ValueError("animation startFrame, endFrame, frameStep, and fps must be integers.")
    if end_frame < start_frame:
        raise ValueError("animation.endFrame must be greater than or equal to startFrame.")
    if frame_step not in (1, 2, 4):
        raise ValueError("animation.frameStep must be 1, 2, or 4.")
    if not 1 <= fps <= 120:
        raise ValueError("animation.fps must be between 1 and 120.")
    output_format = str(anim.get("outputFormat", "MP4")).upper()
    if output_format not in ("MP4", "PNG_SEQUENCE"):
        raise ValueError("animation.outputFormat must be MP4 or PNG_SEQUENCE.")
    frames_dir = anim.get("framesDir")
    if not isinstance(frames_dir, str) or not os.path.isabs(frames_dir):
        raise ValueError("animation.framesDir must be an absolute path.")
    if output_format == "MP4":
        mp4_path = anim.get("mp4Path")
        if not isinstance(mp4_path, str) or not os.path.isabs(mp4_path) or not mp4_path.lower().endswith(".mp4"):
            raise ValueError("animation.mp4Path must be an absolute .mp4 path.")
    return payload


def render_animation_job(payload):
    global ACTIVE_JOB_ID
    job_id = payload["jobId"]
    anim = payload["animation"]
    start_frame = int(anim["startFrame"])
    end_frame = int(anim["endFrame"])
    frame_step = int(anim["frameStep"])
    fps = int(anim["fps"])
    output_format = str(anim.get("outputFormat", "MP4")).upper()
    frames_dir = anim["framesDir"]
    mp4_path = anim.get("mp4Path")
    frame_list = list(range(start_frame, end_frame + 1, frame_step))
    total_frames = len(frame_list)

    try:
        if CANCEL_RENDER.is_set():
            raise concurrent.futures.CancelledError("Animation render was cancelled before it started.")
        _reset_render_progress(job_id, "모델 불러오는 중", is_animation=True, total_frames=total_frames)
        model_inputs = payload.get("inputs") or [payload["input"]]
        cache_hit = load_or_reuse_models(model_inputs)
        bounds = normalize_models(model_inputs, reference_frame=start_frame)
        _set_render_stage("씬 구성 중")

        if output_format == "PNG_SEQUENCE":
            payload = dict(payload)
            payload["output"] = dict(payload["output"], transparentBackground=True)
        setup_scene(payload, bounds, CACHED_MODEL_ANALYSIS)

        scene = bpy.context.scene
        scene.render.use_persistent_data = True
        scene.render.use_lock_interface = True
        scene.render.fps = fps
        scene.frame_start = start_frame
        scene.frame_end = end_frame
        if output_format == "PNG_SEQUENCE":
            scene.render.film_transparent = True
            scene.render.image_settings.color_mode = "RGBA"

        est_frame = estimate_single_frame_seconds(CACHED_MODEL_ANALYSIS, payload["output"], scene.cycles.time_limit)
        with STATUS_LOCK:
            RENDER_PROGRESS["timeLimitSeconds"] = float(scene.cycles.time_limit)
            RENDER_PROGRESS["estimatedFrameSeconds"] = est_frame
            RENDER_PROGRESS["warmFrameSeconds"] = est_frame * 0.75

        os.makedirs(frames_dir, exist_ok=True)
        rendered_paths = []
        warm_durations = []

        for seq_idx, frame_num in enumerate(frame_list, start=1):
            if CANCEL_RENDER.is_set():
                raise concurrent.futures.CancelledError("Animation render was cancelled.")
            scene.frame_set(frame_num)
            frame_path = os.path.join(frames_dir, f"frame_{seq_idx:04d}.png")
            scene.render.filepath = frame_path
            frame_t0 = time.monotonic()
            with STATUS_LOCK:
                RENDER_PROGRESS["currentFrame"] = seq_idx
                RENDER_PROGRESS["currentFrameNumber"] = frame_num
                RENDER_PROGRESS["frameStartedAt"] = frame_t0
                RENDER_PROGRESS["blenderTimeSeconds"] = None
                RENDER_PROGRESS["remainingSeconds"] = None
                RENDER_PROGRESS["remainingRecordedAt"] = 0.0
                RENDER_PROGRESS["phase"] = "rendering"
                RENDER_PROGRESS["stage"] = f"프레임 {seq_idx}/{total_frames} 렌더링 중"

            bpy.ops.render.render(write_still=True)
            if CANCEL_RENDER.is_set():
                raise concurrent.futures.CancelledError("Animation render was cancelled.")
            if not os.path.isfile(frame_path):
                raise RuntimeError("Blender completed frame %d without writing PNG." % frame_num)

            frame_dt = max(0.1, time.monotonic() - frame_t0)
            rendered_paths.append(frame_path)
            with STATUS_LOCK:
                RENDER_PROGRESS["completedFrames"] = seq_idx
                RENDER_PROGRESS["latestFramePath"] = frame_path
                if seq_idx == 1:
                    RENDER_PROGRESS["estimatedFrameSeconds"] = frame_dt
                    RENDER_PROGRESS["warmFrameSeconds"] = frame_dt * 0.75
                else:
                    warm_durations.append(frame_dt)
                    RENDER_PROGRESS["warmFrameSeconds"] = sum(warm_durations) / len(warm_durations)
                    RENDER_PROGRESS["warmFrameCount"] = len(warm_durations)

        final_output_path = frames_dir
        if output_format == "MP4":
            with STATUS_LOCK:
                RENDER_PROGRESS["phase"] = "encoding"
                RENDER_PROGRESS["stage"] = "MP4 (H.264) 인코딩 중"
            encode_png_sequence_to_mp4(
                rendered_paths,
                mp4_path,
                payload["output"]["width"],
                payload["output"]["height"],
                fps,
            )
            final_output_path = mp4_path

        return {
            "jobId": job_id,
            "outputFormat": output_format,
            "outputPath": final_output_path,
            "framesDir": frames_dir,
            "frameCount": len(rendered_paths),
            "fps": fps,
            "latestFramePath": rendered_paths[-1],
            "cacheHit": cache_hit,
            "analysis": CACHED_MODEL_ANALYSIS,
            "bounds": {
                "minimum": list(bounds["minimum"]),
                "maximum": list(bounds["maximum"]),
                "dimensions": list(bounds["dimensions"]),
            },
        }
    finally:
        try:
            bpy.data.orphans_purge(do_recursive=True)
        finally:
            with STATUS_LOCK:
                ACTIVE_JOB_ID = None
                RENDER_PROGRESS["jobId"] = None
                RENDER_PROGRESS["startedAt"] = 0.0
                RENDER_PROGRESS["isAnimation"] = False
                CANCEL_RENDER.clear()


def render_job(payload):
    global ACTIVE_JOB_ID
    job_id = payload["jobId"]
    try:
        if CANCEL_RENDER.is_set():
            raise concurrent.futures.CancelledError("Render was cancelled before it started.")
        _reset_render_progress(job_id, "모델 불러오는 중")
        model_inputs = payload.get("inputs") or [payload["input"]]
        cache_hit = load_or_reuse_models(model_inputs)
        bounds = normalize_models(model_inputs)
        _set_render_stage("씬 구성 중")
        setup_scene(payload, bounds, CACHED_MODEL_ANALYSIS)
        _set_render_stage("Cycles CPU 렌더링 중", time_limit_seconds=bpy.context.scene.cycles.time_limit)
        bpy.ops.render.render(write_still=True)
        if CANCEL_RENDER.is_set():
            raise concurrent.futures.CancelledError("Render was cancelled.")
        output_path = payload["output"]["filePath"]
        if not os.path.isfile(output_path):
            raise RuntimeError("Blender completed without producing the requested PNG.")
        return {
            "jobId": job_id,
            "filePath": output_path,
            "cacheHit": cache_hit,
            "analysis": CACHED_MODEL_ANALYSIS,
            "bounds": {
                "minimum": list(bounds["minimum"]),
                "maximum": list(bounds["maximum"]),
                "dimensions": list(bounds["dimensions"]),
            },
        }
    finally:
        try:
            bpy.data.orphans_purge(do_recursive=True)
        finally:
            with STATUS_LOCK:
                ACTIVE_JOB_ID = None
                RENDER_PROGRESS["jobId"] = None
                RENDER_PROGRESS["startedAt"] = 0.0
                CANCEL_RENDER.clear()


class WorkerRequestHandler(BaseHTTPRequestHandler):
    server_version = "Studio10Worker/1.0"

    def _authorized(self):
        supplied = self.headers.get("X-Auth-Token", "")
        if not hmac.compare_digest(supplied, self.server.auth_token):
            json_response(self, 401, {"error": "Unauthorized"})
            return False
        return True

    def do_GET(self):
        if not self._authorized():
            return
        if self.path == "/progress":
            json_response(self, 200, get_render_progress())
            return
        if self.path != "/health":
            json_response(self, 404, {"error": "Not found"})
            return
        with STATUS_LOCK:
            active_job_id = ACTIVE_JOB_ID
        json_response(self, 200, {"status": "ok", "activeJobId": active_job_id})

    def do_POST(self):
        global ACTIVE_JOB_ID
        if not self._authorized():
            return
        if self.path == "/cancel":
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
                if content_length <= 0 or content_length > 4096:
                    raise ValueError("Cancellation request body size is invalid.")
                payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
                job_id = payload.get("jobId")
                if not isinstance(job_id, str) or not job_id:
                    raise ValueError("Cancellation request jobId is invalid.")
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                json_response(self, 400, {"error": str(error)})
                return

            with STATUS_LOCK:
                active_job_id = ACTIVE_JOB_ID
                accepted = active_job_id == job_id
                if accepted:
                    CANCEL_RENDER.set()
            if accepted:
                json_response(self, 200, {"accepted": True, "jobId": active_job_id})
            else:
                json_response(self, 200, {"accepted": False, "jobId": job_id})
            return
        if self.path == "/convert":
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
                if content_length <= 0 or content_length > 65536:
                    raise ValueError("Convert request body size is invalid.")
                payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
                if not isinstance(payload, dict):
                    raise ValueError("Convert request must be a JSON object.")
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                json_response(self, 400, {"error": str(error)})
                return

            with STATUS_LOCK:
                if ACTIVE_JOB_ID is not None:
                    json_response(self, 409, {"error": "A render is already active."})
                    return
            result = concurrent.futures.Future()
            RENDER_QUEUE.put((convert_job, payload, result))
            try:
                json_response(self, 200, result.result())
            except Exception as error:
                json_response(self, 500, {"error": str(error)})
                print("Convert job failed: %s" % error, flush=True)
            return
        if self.path == "/inspect":
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
                if content_length <= 0 or content_length > 65536:
                    raise ValueError("Inspect request body size is invalid.")
                payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
                if not isinstance(payload, dict):
                    raise ValueError("Inspect request must be a JSON object.")
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                json_response(self, 400, {"error": str(error)})
                return

            with STATUS_LOCK:
                if ACTIVE_JOB_ID is not None:
                    json_response(self, 409, {"error": "A render is already active."})
                    return
            result = concurrent.futures.Future()
            RENDER_QUEUE.put((inspect_job, payload, result))
            try:
                json_response(self, 200, result.result())
            except Exception as error:
                json_response(self, 500, {"error": str(error)})
                print("Inspect job failed: %s" % error, flush=True)
            return
        if self.path == "/render-animation":
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
                if content_length <= 0 or content_length > MAX_REQUEST_BYTES:
                    raise ValueError("Animation request body size is invalid.")
                payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
                validate_animation_payload(payload)
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                json_response(self, 400, {"error": str(error)})
                return

            anim = payload["animation"]
            total_frames = len(range(int(anim["startFrame"]), int(anim["endFrame"]) + 1, int(anim["frameStep"])))
            with STATUS_LOCK:
                if ACTIVE_JOB_ID is not None:
                    json_response(self, 409, {"error": "A render is already active."})
                    return
                ACTIVE_JOB_ID = payload["jobId"]
                _reset_render_progress_locked(
                    payload["jobId"],
                    "애니메이션 준비 중",
                    is_animation=True,
                    total_frames=total_frames,
                )
                CANCEL_RENDER.clear()
            result = concurrent.futures.Future()
            RENDER_QUEUE.put((render_animation_job, payload, result))
            try:
                json_response(self, 200, result.result())
            except Exception as error:
                json_response(self, 500, {"error": str(error)})
                print("Animation render job %s failed: %s" % (payload.get("jobId"), error), flush=True)
            return
        if self.path != "/render":
            json_response(self, 404, {"error": "Not found"})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > MAX_REQUEST_BYTES:
                raise ValueError("Request body size is invalid.")
            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
            validate_request(payload)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            json_response(self, 400, {"error": str(error)})
            return

        with STATUS_LOCK:
            if ACTIVE_JOB_ID is not None:
                json_response(self, 409, {"error": "A render is already active."})
                return
            ACTIVE_JOB_ID = payload["jobId"]
            _reset_render_progress_locked(payload["jobId"], "모델 불러오는 중")
            CANCEL_RENDER.clear()
        result = concurrent.futures.Future()
        RENDER_QUEUE.put((render_job, payload, result))
        try:
            json_response(self, 200, result.result())
        except Exception as error:
            json_response(self, 500, {"error": str(error)})
            print("Render job %s failed: %s" % (payload.get("jobId"), error), flush=True)

    def log_message(self, format_string, *args):
        print("HTTP: " + format_string % args)


def serve(port, token):
    if not token:
        raise ValueError("An authentication token is required.")

    if _on_render_stats not in bpy.app.handlers.render_stats:
        bpy.app.handlers.render_stats.append(_on_render_stats)

    server = ThreadingHTTPServer(("127.0.0.1", port), WorkerRequestHandler)
    server.daemon_threads = True
    server.auth_token = token
    server_thread = threading.Thread(target=server.serve_forever, name="worker-http", daemon=True)
    server_thread.start()
    print("Studio10 Blender worker ready on 127.0.0.1:%d" % port, flush=True)

    try:
        while server_thread.is_alive():
            try:
                task_fn, payload, result = RENDER_QUEUE.get(timeout=0.25)
            except queue.Empty:
                continue
            try:
                result.set_result(task_fn(payload))
            except Exception as error:
                result.set_exception(error)
                print("Worker job %s failed: %s" % (payload.get("jobId", task_fn.__name__), error), flush=True)
    finally:
        server.shutdown()
        server.server_close()
        server_thread.join(timeout=2.0)


if __name__ == "__main__":
    serve(**vars(parse_arguments()))
