using System.IO;
using System.IO.Compression;
using System.Reflection;

namespace Studio10.Host.Services;

internal sealed record StudioRuntimePaths(string WorkspaceRoot, string UiRoot);

internal static class StudioRuntime
{
    private const string BundleResourceName = "Studio10.RuntimeBundle.zip";
    private static readonly Lazy<StudioRuntimePaths> RuntimePaths = new(Resolve);

    public static StudioRuntimePaths EnsureAvailable() => RuntimePaths.Value;

    private static StudioRuntimePaths Resolve()
    {
        var assembly = Assembly.GetExecutingAssembly();
        using var bundle = assembly.GetManifestResourceStream(BundleResourceName);
        return bundle is null ? ResolveWorkspaceFolder() : ExtractBundle(assembly);
    }

    private static StudioRuntimePaths ResolveWorkspaceFolder()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory);
             directory is not null;
             directory = directory.Parent)
        {
            var workerPath = Path.Combine(directory.FullName, "engine", "worker_server.py");
            var blenderPath = Path.Combine(directory.FullName, "engine", "blender", "blender.exe");
            var directUiPath = Path.Combine(directory.FullName, "wwwroot");
            if (File.Exists(workerPath) && File.Exists(blenderPath) && File.Exists(Path.Combine(directUiPath, "index.html")))
            {
                return new StudioRuntimePaths(directory.FullName, directUiPath);
            }
            var devUiPath = Path.Combine(directory.FullName, "host", "Studio10.Host", "wwwroot");
            if (File.Exists(workerPath) && File.Exists(blenderPath) && File.Exists(Path.Combine(devUiPath, "index.html")))
            {
                return new StudioRuntimePaths(directory.FullName, devUiPath);
            }
        }

        throw new DirectoryNotFoundException(
            "The Studio10 runtime bundle is missing and the development workspace could not be located.");
    }

    private static StudioRuntimePaths ExtractBundle(Assembly assembly)
    {
        var bundleId = ReadBundleId(assembly);
        var localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var runtimeParent = Path.Combine(localData, "Studio10", "Runtime");
        var runtimeRoot = Path.Combine(runtimeParent, bundleId);
        Directory.CreateDirectory(runtimeParent);
        if (IsCompleteRuntime(runtimeRoot, bundleId))
        {
            return CreatePaths(runtimeRoot);
        }
        if (Directory.Exists(runtimeRoot))
        {
            throw new InvalidDataException(
                $"The extracted Studio10 runtime at '{runtimeRoot}' is incomplete. Remove that folder and retry.");
        }

        var stagingRoot = Path.Combine(runtimeParent, $"extracting-{Guid.NewGuid():N}");
        Directory.CreateDirectory(stagingRoot);
        try
        {
            using var bundle = assembly.GetManifestResourceStream(BundleResourceName)
                ?? throw new InvalidDataException("The embedded Studio10 runtime bundle could not be opened.");
            using var archive = new ZipArchive(bundle, ZipArchiveMode.Read);
            foreach (var entry in archive.Entries)
            {
                if (string.IsNullOrEmpty(entry.Name))
                {
                    continue;
                }

                var normalizedEntryName = entry.FullName.Replace('\\', '/');
                if (Path.IsPathRooted(normalizedEntryName) ||
                    normalizedEntryName.Split('/').Any(segment => segment is "" or "." or ".."))
                {
                    throw new InvalidDataException($"The runtime bundle contains an invalid path: {entry.FullName}");
                }

                var entryPath = Path.GetFullPath(Path.Combine(
                    stagingRoot,
                    normalizedEntryName.Replace('/', Path.DirectorySeparatorChar)));
                var stagingPrefix = Path.GetFullPath(stagingRoot) + Path.DirectorySeparatorChar;
                if (!entryPath.StartsWith(stagingPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidDataException($"The runtime bundle contains an invalid path: {entry.FullName}");
                }

                Directory.CreateDirectory(Path.GetDirectoryName(entryPath)!);
                using var input = entry.Open();
                using var output = new FileStream(entryPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                input.CopyTo(output);
            }

            if (!IsCompleteRuntime(stagingRoot, bundleId))
            {
                throw new InvalidDataException("The embedded Studio10 runtime bundle is incomplete.");
            }

            Directory.Move(stagingRoot, runtimeRoot);
            return CreatePaths(runtimeRoot);
        }
        finally
        {
            if (Directory.Exists(stagingRoot))
            {
                Directory.Delete(stagingRoot, recursive: true);
            }
        }
    }

    private static string ReadBundleId(Assembly assembly)
    {
        using var bundle = assembly.GetManifestResourceStream(BundleResourceName)
            ?? throw new InvalidDataException("The embedded Studio10 runtime bundle could not be opened.");
        using var archive = new ZipArchive(bundle, ZipArchiveMode.Read);
        var idEntry = archive.GetEntry("runtime-id.txt")
            ?? throw new InvalidDataException("The embedded Studio10 runtime bundle has no build identifier.");
        using var reader = new StreamReader(idEntry.Open());
        var bundleId = reader.ReadToEnd().Trim();
        if (bundleId.Length != 64 || bundleId.Any(character => !Uri.IsHexDigit(character)))
        {
            throw new InvalidDataException("The embedded Studio10 runtime bundle has an invalid build identifier.");
        }

        return bundleId.ToLowerInvariant();
    }

    private static bool IsCompleteRuntime(string root, string bundleId)
    {
        var idPath = Path.Combine(root, "runtime-id.txt");
        return File.Exists(idPath) &&
            string.Equals(File.ReadAllText(idPath).Trim(), bundleId, StringComparison.Ordinal) &&
            File.Exists(Path.Combine(root, "engine", "worker_server.py")) &&
            File.Exists(Path.Combine(root, "engine", "blender", "blender.exe")) &&
            File.Exists(Path.Combine(root, "wwwroot", "index.html")) &&
            File.Exists(Path.Combine(root, "wwwroot", "studio_presets.json"));
    }

    private static StudioRuntimePaths CreatePaths(string root) =>
        new(root, Path.Combine(root, "wwwroot"));
}
