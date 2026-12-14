# Studio10 Copilot Development Instructions

All implementations MUST strictly follow `docs/MASTER_PRD.md`. Never substitute real logic with mock data, placeholder images, or unapproved third-party packages.

## 1. 3-Tier Hybrid Architecture (Strict)
- **Tier 1 (UI & Preview):** Vanilla HTML5 / CSS3 / TypeScript(JS) + Three.js. Do NOT use Electron or external heavy UI frameworks unless explicitly requested.
- **Tier 2 (Host & Backend):** C# (.NET 8) WPF + WebView2 Runtime. Manage OS dialogs, JSON validation, render queue, and worker lifecycle here.
- **Tier 3 (Render Engine):** Headless Blender 4.2+ (`engine/blender/blender.exe`) running `worker_server.py` as a persistent local HTTP **Warm Worker**.

## 2. IPC, Security & Process Lifecycle
- **Dynamic Port & Auth:** C# assigns an available localhost port and a per-session GUID passed via CLI args; every HTTP request MUST validate the `X-Auth-Token` header.
- **No Zombie Processes:** C# MUST bind the Blender worker process to a Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) via P/Invoke.
- **WebView2 Local Assets:** Never use `file://` URLs. Map static UI to `https://app.studio10.local/` and temp/GLB cache to `https://cache.studio10.local/` via `SetVirtualHostNameToFolderMapping`.
- **Warm Worker Reuse:** Never restart Blender per render. Cache the currently loaded `.glb` in memory when only camera/studio/lights change, and run `bpy.data.orphans_purge(do_recursive=True)` after every job.

## 3. Coordinate System & Look-Dev Parity
- **Coordinate Conversion:** Convert Three.js (Y-Up) coordinates to Blender (Z-Up) centrally in **C#** using $(x_b, y_b, z_b) = (x_t, -z_t, y_t)$ before sending `RenderRequest v1.0` JSON.
- **Camera & Color Parity:** Match Three.js `PerspectiveCamera` vertical FOV to Blender's 36mm sensor focal length, and enforce `THREE.AgXToneMapping` to match Blender's `AgX` view transform.

## 4. CPU 10-Second Rendering Rules
- **Cycles CPU Only:** Use Intel Embree CPU device (`threads = logical_cores - 1`), `use_adaptive_sampling = True` (`0.03`), `samples = 24`, `max_bounces = 4`, `diffuse_bounces = 2`, `glossy_bounces = 3`, and disable reflective/refractive caustics.
- **Hard Time Limit:** Dynamically set `scene.cycles.time_limit` (default `6.8` sec) so total end-to-end execution stays $\le 10.0\text{s}$.
- **Multi-Pass Denoising:** Always enable Intel OIDN with `RGB_ALBEDO_NORMAL` passes and `ACCURATE` prefilter.

## 5. Asset & Code Conventions
- Strictly adhere to the `RenderRequest v1.0` JSON schema defined in `docs/MASTER_PRD.md` Section 3.4.
- Handle corrupted GLBs, high-poly meshes ($> 300,000$ tris), and transmissive/glass materials safely without crashing the worker.