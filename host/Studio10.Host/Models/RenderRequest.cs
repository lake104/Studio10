using System.IO;
using System.Text.Json.Serialization;

namespace Studio10.Host.Models;

internal sealed record RenderRequest(
    string JobId,
    RenderInput Input,
    RenderOutput Output,
    RenderEngineSettings RenderEngine,
    CameraSettings Camera,
    StudioSettings Studio,
    IReadOnlyList<LightSettings> Lights,
    IReadOnlyList<RenderInput>? Inputs = null,
    AnimationSettings? Animation = null)
{
    public static RenderRequest CreateForModel(string glbPath, StudioPreset preset)
    {
        var jobId = $"req_{DateTime.UtcNow:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}";
        var cacheDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Studio10",
            "Cache");

        return new RenderRequest(
            jobId,
            new RenderInput(glbPath, true, 1.0, true, [0.0, 0.0, 0.0]),
            new RenderOutput(
                Path.Combine(cacheDirectory, $"{jobId}.png"),
                "PNG",
                8,
                preset.TransparentBackground,
                1080,
                1080),
            new RenderEngineSettings(
                12.0,
                20,
                0.04,
                true,
                "RGB_ALBEDO_NORMAL",
                3,
                preset.ColorManagement),
            new CameraSettings([0.0, 0.0, 0.0], [0.0, 0.0, 0.0], preset.FocalLengthMm, false, 2.8),
            preset.Studio,
            preset.Lights);
    }
}

internal sealed record RenderInput(
    string GlbPath,
    bool AutoNormalize,
    double TargetScaleMeters,
    bool AlignBottomToZero,
    IReadOnlyList<double> ModelRotationDeg,
    IReadOnlyList<double>? ModelPosition = null,
    string? AssetUrl = null);

internal sealed record RenderOutput(
    string FilePath,
    string Format,
    int ColorDepth,
    bool TransparentBackground,
    int Width,
    int Height);

internal sealed record RenderEngineSettings(
    double MaxTimeBudgetSec,
    int Samples,
    double AdaptiveThreshold,
    bool UseDenoise,
    string DenoisePasses,
    int MaxBounces,
    ColorManagementSettings ColorManagement);

internal sealed record ColorManagementSettings(string ViewTransform, string Look, double Exposure);

internal sealed record CameraSettings(
    IReadOnlyList<double> Position,
    IReadOnlyList<double> Target,
    double FocalLengthMm,
    bool DofEnabled,
    double FStop,
    IReadOnlyList<double>? Rotation = null);

internal sealed record StudioSettings(
    string PresetId,
    string BackdropType,
    WallSettings Wall,
    FloorSettings Floor,
    HdriSettings Hdri);

internal sealed record WallSettings(
    string ColorHex,
    bool GradientEnabled,
    string GradientTopHex,
    double CurvatureRadius,
    double DistanceFromCenter,
    double Roughness);

internal sealed record FloorSettings(
    string MaterialType,
    string ColorHex,
    double Roughness,
    double Specular,
    bool ShadowCatcherOnly);

internal sealed record HdriSettings(
    bool Enabled,
    string AssetId,
    double Strength,
    double RotationDeg,
    string? AssetUrl = null,
    string? FilePath = null,
    string? FileName = null);

internal sealed record LightSettings(
    string Id,
    string Role,
    bool Enabled,
    string Shape,
    double PowerWatts,
    string ColorMode,
    int Kelvin,
    string ColorHex,
    double SizeX,
    double SizeY,
    double AzimuthDeg,
    double ElevationDeg,
    double Distance,
    double SpreadDeg);

internal sealed record StudioPreset(
    string Id,
    string Name,
    string Description,
    bool TransparentBackground,
    double FocalLengthMm,
    ColorManagementSettings ColorManagement,
    StudioSettings Studio,
    IReadOnlyList<LightSettings> Lights);

internal sealed record ModelAnalysis(
    [property: JsonPropertyName("triangleCount")] int TriangleCount,
    [property: JsonPropertyName("averageMetallic")] double AverageMetallic,
    [property: JsonPropertyName("averageRoughness")] double AverageRoughness,
    [property: JsonPropertyName("isHighPoly")] bool IsHighPoly,
    [property: JsonPropertyName("isTransparent")] bool IsTransparent,
    [property: JsonPropertyName("recommendedPresetIds")] IReadOnlyList<string> RecommendedPresetIds,
    [property: JsonPropertyName("warnings")] IReadOnlyList<string> Warnings);

internal sealed record RenderBounds(
    [property: JsonPropertyName("minimum")] IReadOnlyList<double> Minimum,
    [property: JsonPropertyName("maximum")] IReadOnlyList<double> Maximum,
    [property: JsonPropertyName("dimensions")] IReadOnlyList<double> Dimensions);

internal sealed record AnimationSettings(
    int StartFrame,
    int EndFrame,
    int FrameStep,
    int Fps,
    string OutputFormat,
    string? FramesDir = null,
    string? Mp4Path = null);

internal sealed record AnimationMetadata(
    [property: JsonPropertyName("hasAnimation")] bool HasAnimation,
    [property: JsonPropertyName("startFrame")] int StartFrame,
    [property: JsonPropertyName("endFrame")] int EndFrame,
    [property: JsonPropertyName("fps")] int Fps,
    [property: JsonPropertyName("keyframeCount")] int KeyframeCount);

internal sealed record ConvertResult(
    [property: JsonPropertyName("glbPath")] string GlbPath,
    [property: JsonPropertyName("sourceFormat")] string SourceFormat,
    [property: JsonPropertyName("animation")] AnimationMetadata? Animation);

internal sealed record InspectResult(
    [property: JsonPropertyName("animation")] AnimationMetadata? Animation);

internal sealed record RenderResult(
    [property: JsonPropertyName("jobId")] string JobId,
    [property: JsonPropertyName("filePath")] string FilePath,
    [property: JsonPropertyName("cacheHit")] bool CacheHit,
    [property: JsonPropertyName("analysis")] ModelAnalysis Analysis,
    [property: JsonPropertyName("bounds")] RenderBounds Bounds);

internal sealed record AnimationRenderResult(
    [property: JsonPropertyName("jobId")] string JobId,
    [property: JsonPropertyName("outputFormat")] string OutputFormat,
    [property: JsonPropertyName("outputPath")] string OutputPath,
    [property: JsonPropertyName("framesDir")] string FramesDir,
    [property: JsonPropertyName("frameCount")] int FrameCount,
    [property: JsonPropertyName("fps")] int Fps,
    [property: JsonPropertyName("latestFramePath")] string LatestFramePath,
    [property: JsonPropertyName("cacheHit")] bool CacheHit,
    [property: JsonPropertyName("analysis")] ModelAnalysis Analysis,
    [property: JsonPropertyName("bounds")] RenderBounds Bounds);

internal sealed record RenderProgress(
    [property: JsonPropertyName("activeJobId")] string? ActiveJobId,
    [property: JsonPropertyName("elapsedSeconds")] double ElapsedSeconds,
    [property: JsonPropertyName("remainingSeconds")] double? RemainingSeconds,
    [property: JsonPropertyName("estimatedTotalSeconds")] double? EstimatedTotalSeconds,
    [property: JsonPropertyName("progressPercent")] double ProgressPercent,
    [property: JsonPropertyName("sampleCurrent")] int SampleCurrent,
    [property: JsonPropertyName("sampleTotal")] int SampleTotal,
    [property: JsonPropertyName("stage")] string Stage,
    [property: JsonPropertyName("isAnimation")] bool IsAnimation = false,
    [property: JsonPropertyName("completedFrames")] int CompletedFrames = 0,
    [property: JsonPropertyName("totalFrames")] int TotalFrames = 0,
    [property: JsonPropertyName("currentFrame")] int CurrentFrame = 0,
    [property: JsonPropertyName("currentFrameNumber")] int CurrentFrameNumber = 0,
    [property: JsonPropertyName("latestFramePath")] string? LatestFramePath = null);
