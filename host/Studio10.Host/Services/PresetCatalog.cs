using System.IO;
using System.Text.Json;
using Studio10.Host.Models;

namespace Studio10.Host.Services;

internal static class PresetCatalog
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true
    };

    public static IReadOnlyList<StudioPreset> Load(string uiRoot)
    {
        var path = Path.GetFullPath(Path.Combine(uiRoot, "..", "Presets", "studio_presets.json"));
        if (!File.Exists(path))
        {
            path = Path.Combine(uiRoot, "studio_presets.json");
        }
        if (!File.Exists(path))
        {
            throw new FileNotFoundException("The built-in studio preset catalog is missing.", path);
        }

        using var stream = File.OpenRead(path);
        var presets = JsonSerializer.Deserialize<List<StudioPreset>>(stream, JsonOptions)
            ?? throw new InvalidDataException("The studio preset catalog is empty or invalid.");
        if (presets.Count == 0 || presets.Any(preset =>
                string.IsNullOrWhiteSpace(preset.Id) ||
                string.IsNullOrWhiteSpace(preset.Name) ||
                preset.Studio is null ||
                preset.ColorManagement is null ||
                preset.Lights is null))
        {
            throw new InvalidDataException("The studio preset catalog must contain at least one complete preset.");
        }

        return presets;
    }
}
