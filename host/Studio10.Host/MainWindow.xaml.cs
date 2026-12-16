using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Media.Imaging;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Studio10.Host.Models;
using Studio10.Host.Services;

namespace Studio10.Host;

public partial class MainWindow : Window
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true,
        WriteIndented = true,
        MaxDepth = 32
    };

    private const long MaximumStagedFileBytes = 200L * 1024 * 1024;
    private const long MaximumBridgeImageBytes = 64L * 1024 * 1024;
    private static readonly HashSet<string> SupportedModelExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".glb", ".gltf", ".fbx", ".obj", ".stl", ".ply", ".dae", ".abc", ".usd", ".usda", ".usdc", ".usdz", ".blend"
    };
    private const string SceneExtension = ".s10";
    private static readonly HashSet<string> SupportedHdriExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".hdr", ".exr"
    };
    private readonly BlenderWorkerClient _worker = new();
    private readonly Dictionary<string, StagedAsset> _stagedAssets = new(StringComparer.Ordinal);
    private readonly Dictionary<string, StagedHdri> _stagedHdris = new(StringComparer.Ordinal);
    private IReadOnlyList<StudioPreset> _presets = [];
    private string _cacheRoot = "";
    private bool _workerReady;
    private bool _pageReady;
    private CancellationTokenSource? _renderCancellation;
    private string? _activeRenderJobId;
    private string? _lastAnimationOutputPath;
    private string? _lastAnimationOutputFormat;

    public MainWindow()
    {
        InitializeComponent();
        _worker.StatusChanged += Worker_StatusChanged;
    }

    private async void Window_Loaded(object sender, RoutedEventArgs e)
    {
        try
        {
            var runtime = StudioRuntime.EnsureAvailable();
            _cacheRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Studio10",
                "Cache");
            Directory.CreateDirectory(Path.Combine(_cacheRoot, "assets"));
            Directory.CreateDirectory(Path.Combine(_cacheRoot, "renders"));
            Directory.CreateDirectory(Path.Combine(_cacheRoot, "hdri"));

            var uiRoot = runtime.UiRoot;
            if (!Directory.Exists(uiRoot) || !File.Exists(Path.Combine(uiRoot, "index.html")))
            {
                throw new DirectoryNotFoundException("The extracted Studio10 Web UI was not found.");
            }

            _presets = PresetCatalog.Load(uiRoot);
            var userDataFolder = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Studio10",
                "WebView2");
            Directory.CreateDirectory(userDataFolder);
            Browser.CreationProperties = new CoreWebView2CreationProperties
            {
                UserDataFolder = userDataFolder
            };

            await Browser.EnsureCoreWebView2Async();
            var core = Browser.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.SetVirtualHostNameToFolderMapping(
                "app.studio10.local",
                uiRoot,
                CoreWebView2HostResourceAccessKind.Allow);
            core.SetVirtualHostNameToFolderMapping(
                "cache.studio10.local",
                _cacheRoot,
                CoreWebView2HostResourceAccessKind.Allow);
            core.WebMessageReceived += Browser_WebMessageReceived;
            core.NavigationCompleted += Browser_NavigationCompleted;
            core.Navigate("https://app.studio10.local/index.html");

            try
            {
                await _worker.StartAsync(runtime.WorkspaceRoot);
                _workerReady = true;
                SendWorkerStatus("워커 준비됨", true);
            }
            catch (Exception exception)
            {
                _workerReady = false;
                SendWorkerStatus($"워커 시작 실패: {exception.Message}", false);
            }
        }
        catch (Exception exception)
        {
            MessageBox.Show(
                this,
                $"Studio10을 시작하지 못했습니다.\n\n{exception.Message}",
                "Studio10",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
            Close();
        }
    }

    private void Browser_NavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (!e.IsSuccess)
        {
            SendToUi(new { type = "error", message = $"UI 리소스를 불러오지 못했습니다: {e.WebErrorStatus}" });
        }
    }

    private async void Browser_WebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            if (!Uri.TryCreate(e.Source, UriKind.Absolute, out var source) ||
                source.Scheme != Uri.UriSchemeHttps ||
                source.Host != "app.studio10.local")
            {
                throw new InvalidOperationException("Messages are accepted only from the local Studio10 UI.");
            }

            var messageJson = e.TryGetWebMessageAsString();
            using var message = JsonDocument.Parse(messageJson);
            var root = message.RootElement;
            var type = root.GetProperty("type").GetString();
            switch (type)
            {
                case "ready":
                    _pageReady = true;
                    SendInitialization();
                    break;
                case "openFile":
                    await OpenGlbDialogAsync();
                    break;
                case "openHdri":
                    await OpenHdriDialogAsync();
                    break;
                case "stageDroppedFiles":
                    await StageDroppedFilesFromObjectsAsync(e.AdditionalObjects);
                    break;
                case "stageDroppedFile":
                    await StageDroppedFileAsync(root);
                    break;
                case "render":
                    await RenderAsync(root);
                    break;
                case "cancelRender":
                    await CancelRenderAsync();
                    break;
                case "saveImage":
                    await SaveImageAsync(root);
                    break;
                case "saveAnimation":
                    await SaveAnimationAsync();
                    break;
                case "copyImage":
                    CopyImage(root);
                    break;
                case "savePreset":
                    await SavePresetAsync(root);
                    break;
                case "loadPreset":
                    await LoadPresetAsync();
                    break;
                case "copyText":
                    CopyText(root);
                    break;
                case "saveScene":
                    await SaveSceneAsync(root);
                    break;
                case "loadScene":
                    await LoadSceneDialogAsync();
                    break;
                case "saveBatchFolder":
                    await SaveBatchFolderAsync(root);
                    break;
                case "requestPastePreset":
                    PastePresetText();
                    break;
                default:
                    throw new InvalidDataException($"Unsupported UI message type: {type}");
            }
        }
        catch (Exception exception)
        {
            SendToUi(new { type = "error", message = exception.Message });
        }
    }

    private void SendInitialization()
    {
        SendToUi(new
        {
            type = "initialize",
            presets = _presets,
            cpuThreads = Environment.ProcessorCount,
            workerReady = _workerReady
        });
    }

    private async Task OpenGlbDialogAsync()
    {
        var dialog = new OpenFileDialog
        {
            Title = "Studio10 - 3D 모델 파일 열기",
            Filter = "3D 모델 / 씬 파일 (*.glb;*.gltf;*.fbx;*.obj;*.stl;*.ply;*.dae;*.abc;*.usd;*.usda;*.usdc;*.usdz;*.blend;*.s10)|*.glb;*.gltf;*.fbx;*.obj;*.stl;*.ply;*.dae;*.abc;*.usd;*.usda;*.usdc;*.usdz;*.blend;*.s10|Studio10 씬 패키지 (*.s10)|*.s10|glTF Binary (*.glb)|*.glb|모든 파일 (*.*)|*.*",
            CheckFileExists = true,
            Multiselect = true
        };
        if (dialog.ShowDialog(this) != true)
        {
            return;
        }

        foreach (var fileName in dialog.FileNames)
        {
            await StageFileAsync(fileName);
        }
    }

    private async Task StageDroppedFilesFromObjectsAsync(IReadOnlyList<object>? additionalObjects)
    {
        if (additionalObjects is null || additionalObjects.Count == 0)
        {
            return;
        }

        var modelPaths = new List<string>();
        foreach (var item in additionalObjects)
        {
            if (item is CoreWebView2File file && !string.IsNullOrEmpty(file.Path) && File.Exists(file.Path))
            {
                var ext = Path.GetExtension(file.Path);
                if (SupportedModelExtensions.Contains(ext) ||
                    string.Equals(ext, SceneExtension, StringComparison.OrdinalIgnoreCase) ||
                    SupportedHdriExtensions.Contains(ext))
                {
                    modelPaths.Add(file.Path);
                }
            }
        }

        if (modelPaths.Count == 0)
        {
            throw new InvalidDataException("지원되는 3D 모델 파일(.glb, .gltf, .fbx, .obj, .stl, .ply, .dae, .abc, .usd*, .blend)을 드롭하세요.");
        }

        foreach (var modelPath in modelPaths)
        {
            await StageFileAsync(modelPath);
        }
    }

    private async Task StageDroppedFileAsync(JsonElement message)
    {
        var fileName = message.GetProperty("fileName").GetString()
            ?? throw new InvalidDataException("Dropped file name is missing.");
        var base64 = message.GetProperty("base64").GetString()
            ?? throw new InvalidDataException("Dropped file content is missing.");
        var bytes = Convert.FromBase64String(base64);
        if (bytes.LongLength > MaximumStagedFileBytes)
        {
            throw new InvalidDataException("3D files larger than 200 MB are not supported.");
        }

        await StageBytesAsync(fileName, bytes);
    }

    private async Task StageFileAsync(string sourcePath)
    {
        var sourceExt = Path.GetExtension(sourcePath);
        if (string.Equals(sourceExt, SceneExtension, StringComparison.OrdinalIgnoreCase))
        {
            await LoadSceneFromPathAsync(sourcePath);
            return;
        }
        if (SupportedHdriExtensions.Contains(sourceExt))
        {
            await StageHdriFileAsync(sourcePath);
            return;
        }
        var fileInfo = new FileInfo(sourcePath);
        if (!fileInfo.Exists || !SupportedModelExtensions.Contains(fileInfo.Extension))
        {
            throw new InvalidDataException("지원되는 3D 모델 파일(.glb, .gltf, .fbx, .obj, .stl, .ply, .dae, .abc, .usd*, .blend)을 선택하세요.");
        }
        if (fileInfo.Length > MaximumStagedFileBytes)
        {
            throw new InvalidDataException("3D files larger than 200 MB are not supported.");
        }

        var target = CreateStagedPath(fileInfo.Name);
        var renderSourcePath = target.Path;
        AnimationMetadata animation = new(false, 1, 1, 24, 0);
        if (string.Equals(fileInfo.Extension, ".glb", StringComparison.OrdinalIgnoreCase))
        {
            await using var source = new FileStream(sourcePath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
            await using var destination = new FileStream(target.Path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true);
            await source.CopyToAsync(destination);
            if (_workerReady)
            {
                animation = await _worker.InspectModelAsync(target.Path);
            }
        }
        else if (string.Equals(fileInfo.Extension, ".blend", StringComparison.OrdinalIgnoreCase))
        {
            if (!_workerReady)
            {
                throw new InvalidOperationException("워커가 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.");
            }
            var converted = await _worker.ConvertToGlbAsync(sourcePath, target.Path);
            animation = converted.Animation ?? animation;
            renderSourcePath = sourcePath;
        }
        else
        {
            if (!_workerReady)
            {
                throw new InvalidOperationException("워커가 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.");
            }
            var converted = await _worker.ConvertToGlbAsync(sourcePath, target.Path);
            animation = converted.Animation ?? animation;
        }

        _stagedAssets[target.Url] = new StagedAsset(renderSourcePath, target.Path, fileInfo.Name, animation);
        SendAssetStaged(target.Url, fileInfo.Name, animation);
    }

    private async Task StageBytesAsync(string fileName, byte[] bytes)
    {
        var safeName = Path.GetFileName(fileName);
        var extension = Path.GetExtension(safeName);
        if (string.Equals(extension, SceneExtension, StringComparison.OrdinalIgnoreCase))
        {
            var tempScenePath = Path.Combine(_cacheRoot, "assets", $"{Guid.NewGuid():N}{SceneExtension}");
            try
            {
                await File.WriteAllBytesAsync(tempScenePath, bytes);
                await LoadSceneFromPathAsync(tempScenePath);
            }
            finally
            {
                if (File.Exists(tempScenePath))
                {
                    File.Delete(tempScenePath);
                }
            }
            return;
        }
        if (bytes.LongLength > MaximumStagedFileBytes || !SupportedModelExtensions.Contains(extension))
        {
            throw new InvalidDataException("200 MB 이하의 지원되는 3D 모델 파일만 열 수 있습니다.");
        }

        var target = CreateStagedPath(safeName);
        var renderSourcePath = target.Path;
        AnimationMetadata animation = new(false, 1, 1, 24, 0);
        if (string.Equals(extension, ".glb", StringComparison.OrdinalIgnoreCase))
        {
            await File.WriteAllBytesAsync(target.Path, bytes);
            if (_workerReady)
            {
                animation = await _worker.InspectModelAsync(target.Path);
            }
        }
        else if (string.Equals(extension, ".blend", StringComparison.OrdinalIgnoreCase))
        {
            if (!_workerReady)
            {
                throw new InvalidOperationException("워커가 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.");
            }
            var stagedBlendPath = Path.ChangeExtension(target.Path, ".blend");
            await File.WriteAllBytesAsync(stagedBlendPath, bytes);
            var converted = await _worker.ConvertToGlbAsync(stagedBlendPath, target.Path);
            animation = converted.Animation ?? animation;
            renderSourcePath = stagedBlendPath;
        }
        else
        {
            if (!_workerReady)
            {
                throw new InvalidOperationException("워커가 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.");
            }
            var tempPath = Path.Combine(_cacheRoot, "assets", $"{Guid.NewGuid():N}{extension}");
            try
            {
                await File.WriteAllBytesAsync(tempPath, bytes);
                var converted = await _worker.ConvertToGlbAsync(tempPath, target.Path);
                animation = converted.Animation ?? animation;
            }
            finally
            {
                if (File.Exists(tempPath))
                {
                    File.Delete(tempPath);
                }
            }
        }

        _stagedAssets[target.Url] = new StagedAsset(renderSourcePath, target.Path, safeName, animation);
        SendAssetStaged(target.Url, safeName, animation);
    }

    private async Task OpenHdriDialogAsync()
    {
        var dialog = new OpenFileDialog
        {
            Title = "Studio10 - HDRI 환경광 파일 열기",
            Filter = "HDRI 환경광 파일 (*.hdr;*.exr)|*.hdr;*.exr|Radiance HDR (*.hdr)|*.hdr|OpenEXR (*.exr)|*.exr",
            CheckFileExists = true,
            Multiselect = false
        };
        if (dialog.ShowDialog(this) != true)
        {
            return;
        }
        await StageHdriFileAsync(dialog.FileName);
    }

    private async Task StageHdriFileAsync(string sourcePath)
    {
        var fileInfo = new FileInfo(sourcePath);
        if (!fileInfo.Exists || !SupportedHdriExtensions.Contains(fileInfo.Extension))
        {
            throw new InvalidDataException("지원되는 HDRI 환경광 파일(.hdr, .exr)을 선택하세요.");
        }
        if (fileInfo.Length > MaximumStagedFileBytes)
        {
            throw new InvalidDataException("HDRI 파일은 200 MB 이하만 불러올 수 있습니다.");
        }

        var hdriDir = Path.Combine(_cacheRoot, "hdri");
        Directory.CreateDirectory(hdriDir);
        var stem = SanitizeFileStem(Path.GetFileNameWithoutExtension(fileInfo.Name), "env");
        var ext = fileInfo.Extension.ToLowerInvariant();
        var stagedFileName = $"{Guid.NewGuid():N}_{stem}{ext}";
        var stagedPath = Path.Combine(hdriDir, stagedFileName);
        await using (var src = new FileStream(sourcePath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true))
        await using (var dst = new FileStream(stagedPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
        {
            await src.CopyToAsync(dst);
        }
        var hdriUrl = $"https://cache.studio10.local/hdri/{Uri.EscapeDataString(stagedFileName)}";
        _stagedHdris[hdriUrl] = new StagedHdri(stagedPath, fileInfo.Name);
        SendToUi(new
        {
            type = "hdriStaged",
            hdriUrl,
            fileName = fileInfo.Name,
            format = ext.TrimStart('.').ToUpperInvariant()
        });
    }

    private (string Path, string Url) CreateStagedPath(string originalFileName)
    {
        var stem = Path.GetFileNameWithoutExtension(originalFileName);
        var safeStem = new string(stem.Select(character =>
            char.IsLetterOrDigit(character) || character is '-' or '_' ? character : '_').Take(80).ToArray());
        var fileName = $"{Guid.NewGuid():N}_{safeStem}.glb";
        var path = Path.Combine(_cacheRoot, "assets", fileName);
        var url = $"https://cache.studio10.local/assets/{Uri.EscapeDataString(fileName)}";
        return (path, url);
    }

    private void SendAssetStaged(string assetUrl, string fileName, AnimationMetadata animation)
    {
        SendToUi(new { type = "assetStaged", assetUrl, fileName, animation });
    }

    private async Task RenderAsync(JsonElement message)
    {
        if (!_workerReady)
        {
            throw new InvalidOperationException("The Blender worker is not ready.");
        }

        var assetUrl = message.GetProperty("assetUrl").GetString()
            ?? throw new InvalidDataException("A staged model is required before rendering.");
        if (!_stagedAssets.TryGetValue(assetUrl, out var asset) || !File.Exists(asset.Path))
        {
            throw new InvalidDataException("The selected GLB is no longer staged. Please reopen it.");
        }

        var requestElement = message.GetProperty("request");
        var request = JsonSerializer.Deserialize<RenderRequest>(requestElement.GetRawText(), JsonOptions)
            ?? throw new InvalidDataException("The render request is invalid.");
        if (request.JobId.Length is 0 or > 96 ||
            request.JobId.Any(character => !char.IsAsciiLetterOrDigit(character) && character is not '-' and not '_'))
        {
            throw new InvalidDataException("The render job ID contains unsupported characters.");
        }

        var renderPath = Path.Combine(_cacheRoot, "renders", $"{request.JobId}.png");
        RenderInput ResolveInput(RenderInput item, StagedAsset fallbackAsset)
        {
            var resolvedAsset = fallbackAsset;
            if (!string.IsNullOrEmpty(item.AssetUrl))
            {
                if (!_stagedAssets.TryGetValue(item.AssetUrl, out resolvedAsset!) || !File.Exists(resolvedAsset.Path))
                {
                    throw new InvalidDataException("One of the selected 3D models is no longer staged. Please reopen it.");
                }
            }
            return item with
            {
                GlbPath = resolvedAsset.Path,
                ModelPosition = ConvertThreeToBlender(item.ModelPosition ?? [0.0, 0.0, 0.0])
            };
        }

        var resolvedInputs = request.Inputs is { Count: > 0 }
            ? request.Inputs.Select(item => ResolveInput(item, asset)).ToArray()
            : null;
        var animationSettings = request.Animation is not null
            ? request.Animation with
            {
                FramesDir = Path.Combine(_cacheRoot, "renders", request.JobId),
                Mp4Path = Path.Combine(_cacheRoot, "renders", $"{request.JobId}.mp4")
            }
            : null;
        var resolvedHdri = request.Studio.Hdri;
        if (resolvedHdri.Enabled && !string.IsNullOrWhiteSpace(resolvedHdri.AssetUrl))
        {
            if (!_stagedHdris.TryGetValue(resolvedHdri.AssetUrl, out var stagedHdri) || !File.Exists(stagedHdri.Path))
            {
                throw new InvalidDataException("불러온 HDRI 환경광 파일이 캐시에 없습니다. 다시 불러와 주세요.");
            }
            resolvedHdri = resolvedHdri with { FilePath = stagedHdri.Path, FileName = stagedHdri.FileName };
        }
        var hdriActive = resolvedHdri.Enabled &&
            (!string.IsNullOrWhiteSpace(resolvedHdri.FilePath) || !string.IsNullOrWhiteSpace(resolvedHdri.AssetId));
        request = request with
        {
            Input = ResolveInput(request.Input, asset),
            Inputs = resolvedInputs,
            Animation = animationSettings,
            Output = request.Output with { FilePath = renderPath, Format = "PNG", ColorDepth = 8 },
            Camera = request.Camera with
            {
                Position = ConvertThreeToBlender(request.Camera.Position),
                Target = ConvertThreeToBlender(request.Camera.Target)
            },
            Studio = request.Studio with { Hdri = resolvedHdri },
            Lights = hdriActive ? [] : request.Lights.Select(ConvertThreeLightToBlender).ToArray()
        };

        var snapshot = message.TryGetProperty("snapshot", out var snapshotElement)
            ? snapshotElement.Clone()
            : JsonSerializer.SerializeToElement(new { });
        var presetLabel = message.TryGetProperty("presetLabel", out var labelElement) &&
            !string.IsNullOrWhiteSpace(labelElement.GetString())
            ? labelElement.GetString()!
            : request.Studio.PresetId;
        var stopwatch = Stopwatch.StartNew();
        using var cancellation = new CancellationTokenSource();
        using var progressCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellation.Token);
        _renderCancellation = cancellation;
        _activeRenderJobId = request.JobId;
        SendToUi(new { type = "renderStarted", jobId = request.JobId, isAnimation = animationSettings is not null });
        var progressTask = PollRenderProgressAsync(request.JobId, progressCancellation.Token);
        try
        {
            if (animationSettings is not null)
            {
                var animResult = await _worker.RenderAnimationAsync(request, cancellation.Token);
                stopwatch.Stop();
                await progressCancellation.CancelAsync();
                await progressTask;
                _lastAnimationOutputPath = animResult.OutputPath;
                _lastAnimationOutputFormat = animResult.OutputFormat;
                SendToUi(new
                {
                    type = "animationComplete",
                    outputFormat = animResult.OutputFormat,
                    videoUrl = string.Equals(animResult.OutputFormat, "MP4", StringComparison.OrdinalIgnoreCase) && File.Exists(animResult.OutputPath)
                        ? GetCacheUrl(animResult.OutputPath)
                        : null,
                    imageUrl = GetCacheUrl(animResult.LatestFramePath),
                    frameCount = animResult.FrameCount,
                    fps = animResult.Fps,
                    outputPath = animResult.OutputPath,
                    elapsedSeconds = stopwatch.Elapsed.TotalSeconds,
                    cacheHit = animResult.CacheHit,
                    analysis = animResult.Analysis,
                    snapshot,
                    presetName = presetLabel
                });
            }
            else
            {
                var result = await _worker.RenderAsync(request, cancellation.Token);
                stopwatch.Stop();
                await progressCancellation.CancelAsync();
                await progressTask;
                _lastAnimationOutputPath = null;
                _lastAnimationOutputFormat = null;
                SendToUi(new
                {
                    type = "renderComplete",
                    imageUrl = GetCacheUrl(result.FilePath),
                    elapsedSeconds = stopwatch.Elapsed.TotalSeconds,
                    cacheHit = result.CacheHit,
                    analysis = result.Analysis,
                    snapshot,
                    presetName = presetLabel
                });
            }
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            SendToUi(new { type = "renderCancelled" });
        }
        catch (Exception exception)
        {
            SendToUi(new { type = "renderError", message = exception.Message });
        }
        finally
        {
            await progressCancellation.CancelAsync();
            try
            {
                await progressTask;
            }
            catch (OperationCanceledException)
            {
            }
            if (ReferenceEquals(_renderCancellation, cancellation))
            {
                _renderCancellation = null;
                _activeRenderJobId = null;
            }
        }
    }

    private async Task PollRenderProgressAsync(string jobId, CancellationToken cancellationToken)
    {
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                await Task.Delay(150, cancellationToken);
                var progress = await _worker.GetProgressAsync(cancellationToken);
                if (progress is not null && string.Equals(progress.ActiveJobId, jobId, StringComparison.Ordinal))
                {
                    string? latestFrameUrl = null;
                    if (!string.IsNullOrEmpty(progress.LatestFramePath) && File.Exists(progress.LatestFramePath))
                    {
                        latestFrameUrl = GetCacheUrl(progress.LatestFramePath);
                    }
                    SendToUi(new
                    {
                        type = "renderProgress",
                        jobId,
                        elapsedSeconds = progress.ElapsedSeconds,
                        remainingSeconds = progress.RemainingSeconds,
                        estimatedTotalSeconds = progress.EstimatedTotalSeconds,
                        progressPercent = progress.ProgressPercent,
                        sampleCurrent = progress.SampleCurrent,
                        sampleTotal = progress.SampleTotal,
                        stage = progress.Stage,
                        isAnimation = progress.IsAnimation,
                        completedFrames = progress.CompletedFrames,
                        totalFrames = progress.TotalFrames,
                        currentFrame = progress.CurrentFrame,
                        currentFrameNumber = progress.CurrentFrameNumber,
                        latestFrameUrl
                    });
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch
        {
            // Progress polling is best-effort and must not fail the render.
        }
    }

    private async Task CancelRenderAsync()
    {
        if (_renderCancellation is null || _activeRenderJobId is null)
        {
            return;
        }

        var cancellation = _renderCancellation;
        var jobId = _activeRenderJobId;
        if (await _worker.CancelCurrentAsync(jobId))
        {
            cancellation.Cancel();
            await _worker.RestartAfterCancellationAsync();
        }
    }

    private async Task SaveImageAsync(JsonElement message)
    {
        var format = message.GetProperty("format").GetString()?.ToUpperInvariant();
        var extension = format switch
        {
            "PNG" => ".png",
            "WEBP" => ".webp",
            _ => throw new InvalidDataException("Only PNG and WebP export are supported.")
        };
        var bytes = DecodeBridgeBytes(message);
        var sourceName = message.TryGetProperty("fileName", out var nameElement)
            ? Path.GetFileNameWithoutExtension(nameElement.GetString() ?? "render")
            : "render";
        var dialog = new SaveFileDialog
        {
            Title = "렌더 이미지 저장",
            FileName = $"{sourceName}_{DateTime.Now:yyyyMMdd_HHmmss}{extension}",
            DefaultExt = extension,
            AddExtension = true,
            Filter = format == "WEBP" ? "WebP 이미지 (*.webp)|*.webp" : "PNG 이미지 (*.png)|*.png"
        };
        if (dialog.ShowDialog(this) != true)
        {
            return;
        }

        await File.WriteAllBytesAsync(dialog.FileName, bytes);
        SendToUi(new { type = "imageSaved" });
    }

    private async Task SaveAnimationAsync()
    {
        if (string.IsNullOrEmpty(_lastAnimationOutputPath))
        {
            throw new InvalidOperationException("내보낼 애니메이션 렌더 결과가 없습니다.");
        }

        if (string.Equals(_lastAnimationOutputFormat, "MP4", StringComparison.OrdinalIgnoreCase))
        {
            if (!File.Exists(_lastAnimationOutputPath))
            {
                throw new FileNotFoundException("렌더링된 MP4 파일을 찾을 수 없습니다.", _lastAnimationOutputPath);
            }
            var dialog = new SaveFileDialog
            {
                Title = "애니메이션 MP4 저장",
                FileName = $"studio10_anim_{DateTime.Now:yyyyMMdd_HHmmss}.mp4",
                DefaultExt = ".mp4",
                AddExtension = true,
                Filter = "MP4 동영상 (*.mp4)|*.mp4"
            };
            if (dialog.ShowDialog(this) != true)
            {
                return;
            }
            await using var src = new FileStream(_lastAnimationOutputPath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
            await using var dst = new FileStream(dialog.FileName, FileMode.Create, FileAccess.Write, FileShare.None, 81920, true);
            await src.CopyToAsync(dst);
            SendToUi(new { type = "animationSaved", path = dialog.FileName });
            return;
        }

        if (!Directory.Exists(_lastAnimationOutputPath))
        {
            throw new DirectoryNotFoundException("렌더링된 PNG 시퀀스 폴더를 찾을 수 없습니다.");
        }
        var folderDialog = new OpenFolderDialog
        {
            Title = "PNG 시퀀스를 저장할 폴더 선택"
        };
        if (folderDialog.ShowDialog(this) != true)
        {
            return;
        }

        var targetDir = folderDialog.FolderName;
        var frameFiles = Directory.GetFiles(_lastAnimationOutputPath, "frame_*.png").OrderBy(p => p).ToArray();
        foreach (var frameFile in frameFiles)
        {
            var destPath = Path.Combine(targetDir, Path.GetFileName(frameFile));
            File.Copy(frameFile, destPath, overwrite: true);
        }
        SendToUi(new { type = "animationSaved", path = targetDir, count = frameFiles.Length });
    }

    private void CopyImage(JsonElement message)
    {
        var bytes = DecodeBridgeBytes(message);
        using var stream = new MemoryStream(bytes, writable: false);
        var bitmap = BitmapFrame.Create(
            stream,
            BitmapCreateOptions.PreservePixelFormat,
            BitmapCacheOption.OnLoad);
        Clipboard.SetImage(bitmap);
        SendToUi(new { type = "clipboardComplete" });
    }

    private static byte[] DecodeBridgeBytes(JsonElement message)
    {
        var base64 = message.GetProperty("base64").GetString()
            ?? throw new InvalidDataException("Image data is missing.");
        if (base64.Length > MaximumBridgeImageBytes * 4 / 3 + 8)
        {
            throw new InvalidDataException("Image export exceeds the 64 MB limit.");
        }

        var bytes = Convert.FromBase64String(base64);
        if (bytes.LongLength > MaximumBridgeImageBytes)
        {
            throw new InvalidDataException("Image export exceeds the 64 MB limit.");
        }
        return bytes;
    }

    private async Task SavePresetAsync(JsonElement message)
    {
        var preset = message.GetProperty("preset");
        var json = JsonSerializer.Serialize(preset, JsonOptions);
        var dialog = new SaveFileDialog
        {
            Title = "커스텀 프리셋 저장",
            FileName = "studio10_custom.s10preset",
            DefaultExt = ".s10preset",
            AddExtension = true,
            Filter = "Studio10 Preset (*.s10preset)|*.s10preset"
        };
        if (dialog.ShowDialog(this) != true)
        {
            return;
        }

        await File.WriteAllTextAsync(dialog.FileName, json, Encoding.UTF8);
        SendToUi(new { type = "presetSaved", preset });
    }

    private async Task LoadPresetAsync()
    {
        var dialog = new OpenFileDialog
        {
            Title = "커스텀 프리셋 불러오기",
            Filter = "Studio10 Preset (*.s10preset)|*.s10preset",
            CheckFileExists = true,
            Multiselect = false
        };
        if (dialog.ShowDialog(this) != true)
        {
            return;
        }

        var json = await File.ReadAllTextAsync(dialog.FileName, Encoding.UTF8);
        using var document = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 32 });
        var root = document.RootElement;
        if (!root.TryGetProperty("version", out var version) ||
            version.GetString() != "1.0" ||
            !root.TryGetProperty("state", out var state) ||
            !state.TryGetProperty("studio", out _) ||
            !state.TryGetProperty("lights", out _))
        {
            throw new InvalidDataException("The selected file is not a valid Studio10 1.0 preset.");
        }

        SendToUi(new { type = "presetImported", preset = root.Clone() });
    }

    private void CopyText(JsonElement message)
    {
        var text = message.GetProperty("text").GetString() ?? "";
        if (string.IsNullOrWhiteSpace(text))
        {
            throw new InvalidDataException("복사할 텍스트가 비어 있습니다.");
        }
        Clipboard.SetText(text);
        var label = message.TryGetProperty("label", out var labelElement) && !string.IsNullOrWhiteSpace(labelElement.GetString())
            ? labelElement.GetString()!
            : "클립보드에 복사했습니다.";
        SendToUi(new { type = "textCopied", label });
    }

    private async Task SaveSceneAsync(JsonElement message)
    {
        var scene = message.GetProperty("scene");
        var models = scene.GetProperty("models");
        if (models.ValueKind != JsonValueKind.Array || models.GetArrayLength() == 0)
        {
            throw new InvalidDataException("저장할 모델이 없습니다. 먼저 3D 모델을 불러오세요.");
        }
        var sceneName = scene.TryGetProperty("name", out var nameElement) ? nameElement.GetString() ?? "studio10_scene" : "studio10_scene";
        var dialog = new SaveFileDialog
        {
            Title = "Studio10 씬 패키지 저장",
            FileName = $"studio10_scene_{DateTime.Now:yyyyMMdd_HHmmss}{SceneExtension}",
            DefaultExt = SceneExtension,
            AddExtension = true,
            Filter = "Studio10 Scene Package (*.s10)|*.s10"
        };
        if (dialog.ShowDialog(this) != true)
        {
            return;
        }

        var tempPath = dialog.FileName + ".tmp";
        await Task.Run(() =>
        {
            using var stream = new FileStream(tempPath, FileMode.Create, FileAccess.Write, FileShare.None);
            using var zip = new ZipArchive(stream, ZipArchiveMode.Create);
            var modelEntries = new List<object>();
            var index = 0;
            foreach (var model in models.EnumerateArray())
            {
                var assetUrl = model.GetProperty("assetUrl").GetString() ?? "";
                if (!_stagedAssets.TryGetValue(assetUrl, out var asset) || !File.Exists(asset.PreviewGlbPath))
                {
                    throw new InvalidDataException("씬의 일부 모델이 캐시에 없습니다. 모델을 다시 불러온 뒤 저장하세요.");
                }
                var previewEntry = $"models/{index}_preview.glb";
                zip.CreateEntryFromFile(asset.PreviewGlbPath, previewEntry, CompressionLevel.Optimal);
                string? renderEntry = null;
                if (!string.Equals(Path.GetFullPath(asset.Path), Path.GetFullPath(asset.PreviewGlbPath), StringComparison.OrdinalIgnoreCase) &&
                    File.Exists(asset.Path) &&
                    string.Equals(Path.GetExtension(asset.Path), ".blend", StringComparison.OrdinalIgnoreCase))
                {
                    renderEntry = $"models/{index}_source.blend";
                    zip.CreateEntryFromFile(asset.Path, renderEntry, CompressionLevel.Optimal);
                }
                modelEntries.Add(new
                {
                    id = model.TryGetProperty("id", out var idElement) ? idElement.GetString() : Guid.NewGuid().ToString("N"),
                    fileName = asset.FileName,
                    previewEntry,
                    renderEntry,
                    position = model.TryGetProperty("position", out var pos) ? pos.Clone() : JsonSerializer.SerializeToElement(new[] { 0.0, 0.0, 0.0 }),
                    rotationDeg = model.TryGetProperty("rotationDeg", out var rot) ? rot.Clone() : JsonSerializer.SerializeToElement(new[] { 0.0, 0.0, 0.0 }),
                    animation = asset.Animation
                });
                index++;
            }

            var manifest = new
            {
                format = "studio10-scene",
                version = "1.0",
                name = sceneName,
                createdAt = DateTime.UtcNow,
                state = scene.GetProperty("state").Clone(),
                models = modelEntries
            };
            var entry = zip.CreateEntry("scene.json", CompressionLevel.Optimal);
            using var entryStream = entry.Open();
            JsonSerializer.Serialize(entryStream, manifest, JsonOptions);
        });
        File.Move(tempPath, dialog.FileName, overwrite: true);
        SendToUi(new { type = "sceneSaved", path = dialog.FileName, count = models.GetArrayLength() });
    }

    private async Task LoadSceneDialogAsync()
    {
        var dialog = new OpenFileDialog
        {
            Title = "Studio10 씬 패키지 열기",
            Filter = "Studio10 Scene Package (*.s10)|*.s10",
            CheckFileExists = true,
            Multiselect = false
        };
        if (dialog.ShowDialog(this) != true)
        {
            return;
        }
        await LoadSceneFromPathAsync(dialog.FileName);
    }

    private async Task LoadSceneFromPathAsync(string scenePath)
    {
        using var zip = ZipFile.OpenRead(scenePath);
        var manifestEntry = zip.GetEntry("scene.json")
            ?? throw new InvalidDataException("scene.json이 없는 잘못된 .s10 파일입니다.");
        if (manifestEntry.Length > 8L * 1024 * 1024)
        {
            throw new InvalidDataException("scene.json이 너무 큽니다.");
        }
        JsonDocument document;
        await using (var manifestStream = manifestEntry.Open())
        {
            document = await JsonDocument.ParseAsync(manifestStream, new JsonDocumentOptions { MaxDepth = 64 });
        }
        using (document)
        {
            var root = document.RootElement;
            if (!root.TryGetProperty("format", out var format) || format.GetString() != "studio10-scene" ||
                !root.TryGetProperty("version", out var version) || version.GetString() != "1.0" ||
                !root.TryGetProperty("state", out var state) || !state.TryGetProperty("studio", out _) ||
                !root.TryGetProperty("models", out var models) || models.ValueKind != JsonValueKind.Array)
            {
                throw new InvalidDataException("지원되지 않는 Studio10 씬 패키지입니다.");
            }

            var loadedModels = new List<object>();
            foreach (var model in models.EnumerateArray())
            {
                var previewEntryName = model.GetProperty("previewEntry").GetString() ?? "";
                var previewEntry = zip.GetEntry(previewEntryName)
                    ?? throw new InvalidDataException($"패키지에 모델 데이터({previewEntryName})가 없습니다.");
                if (previewEntry.Length > MaximumStagedFileBytes)
                {
                    throw new InvalidDataException("200 MB를 초과하는 모델은 불러올 수 없습니다.");
                }
                var fileName = Path.GetFileName(model.TryGetProperty("fileName", out var fn) ? fn.GetString() ?? "model.glb" : "model.glb");
                var target = CreateStagedPath(fileName);
                await Task.Run(() => previewEntry.ExtractToFile(target.Path, overwrite: false));
                var renderPath = target.Path;
                if (model.TryGetProperty("renderEntry", out var renderElement) &&
                    renderElement.ValueKind == JsonValueKind.String &&
                    zip.GetEntry(renderElement.GetString()!) is { } renderEntry &&
                    string.Equals(Path.GetExtension(renderEntry.FullName), ".blend", StringComparison.OrdinalIgnoreCase) &&
                    renderEntry.Length <= MaximumStagedFileBytes)
                {
                    renderPath = Path.ChangeExtension(target.Path, ".blend");
                    await Task.Run(() => renderEntry.ExtractToFile(renderPath, overwrite: false));
                }
                AnimationMetadata animation = new(false, 1, 1, 24, 0);
                if (model.TryGetProperty("animation", out var animElement) && animElement.ValueKind == JsonValueKind.Object)
                {
                    animation = JsonSerializer.Deserialize<AnimationMetadata>(animElement.GetRawText(), JsonOptions) ?? animation;
                }
                _stagedAssets[target.Url] = new StagedAsset(renderPath, target.Path, fileName, animation);
                loadedModels.Add(new
                {
                    id = model.TryGetProperty("id", out var idElement) ? idElement.GetString() : null,
                    assetUrl = target.Url,
                    fileName,
                    position = model.TryGetProperty("position", out var pos) ? pos.Clone() : JsonSerializer.SerializeToElement(new[] { 0.0, 0.0, 0.0 }),
                    rotationDeg = model.TryGetProperty("rotationDeg", out var rot) ? rot.Clone() : JsonSerializer.SerializeToElement(new[] { 0.0, 0.0, 0.0 }),
                    animation
                });
            }

            SendToUi(new
            {
                type = "sceneLoaded",
                name = root.TryGetProperty("name", out var nameElement) ? nameElement.GetString() : Path.GetFileNameWithoutExtension(scenePath),
                state = state.Clone(),
                models = loadedModels
            });
        }
    }

    private async Task SaveBatchFolderAsync(JsonElement message)
    {
        var items = message.GetProperty("items");
        if (items.ValueKind != JsonValueKind.Array || items.GetArrayLength() == 0)
        {
            throw new InvalidDataException("저장할 배치 렌더 결과가 없습니다.");
        }
        var folderDialog = new OpenFolderDialog { Title = "배치 렌더 컷을 저장할 폴더 선택" };
        if (folderDialog.ShowDialog(this) != true)
        {
            return;
        }
        var targetDir = folderDialog.FolderName;
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var count = 0;
        foreach (var item in items.EnumerateArray())
        {
            var source = ResolveCachePathFromUrl(item.GetProperty("imageUrl").GetString());
            if (source is null || !File.Exists(source))
            {
                continue;
            }
            var baseName = SanitizeFileStem(item.TryGetProperty("fileName", out var nameElement) ? nameElement.GetString() : null, $"shot_{count + 1:00}");
            var candidate = baseName;
            var suffix = 2;
            while (!used.Add(candidate))
            {
                candidate = $"{baseName}_{suffix++}";
            }
            File.Copy(source, Path.Combine(targetDir, candidate + ".png"), overwrite: true);
            count++;
        }
        if (message.TryGetProperty("sheetBase64", out var sheetElement) && sheetElement.ValueKind == JsonValueKind.String)
        {
            var sheetBytes = Convert.FromBase64String(sheetElement.GetString() ?? "");
            if (sheetBytes.LongLength is > 0 and <= MaximumBridgeImageBytes)
            {
                await File.WriteAllBytesAsync(Path.Combine(targetDir, "00_lookbook_sheet.png"), sheetBytes);
            }
        }
        SendToUi(new { type = "batchFolderSaved", path = targetDir, count });
    }

    private string? ResolveCachePathFromUrl(string? url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            uri.Scheme != Uri.UriSchemeHttps ||
            uri.Host != "cache.studio10.local")
        {
            return null;
        }
        var relative = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')).Replace('/', Path.DirectorySeparatorChar);
        var full = Path.GetFullPath(Path.Combine(_cacheRoot, relative));
        var rootFull = Path.GetFullPath(_cacheRoot).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        return full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) ? full : null;
    }

    private static string SanitizeFileStem(string? value, string fallback)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return fallback;
        }
        var invalid = Path.GetInvalidFileNameChars();
        var cleaned = new string(value.Select(c => invalid.Contains(c) || char.IsWhiteSpace(c) ? '_' : c).Take(100).ToArray()).Trim('_', '.');
        return cleaned.Length == 0 ? fallback : cleaned;
    }

    private void PastePresetText()
    {
        var text = Clipboard.ContainsText() ? Clipboard.GetText() : "";
        SendToUi(new { type = "clipboardPresetText", text });
    }

    private void Window_PreviewDragOver(object sender, DragEventArgs e)
    {
        e.Effects = e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }

    private async void Window_PreviewDrop(object sender, DragEventArgs e)
    {
        e.Handled = true;
        if (e.Data.GetData(DataFormats.FileDrop) is not string[] paths || paths.Length == 0)
        {
            return;
        }

        try
        {
            foreach (var path in paths)
            {
                await StageFileAsync(path);
            }
        }
        catch (Exception exception)
        {
            SendToUi(new { type = "error", message = exception.Message });
        }
    }

    private void Worker_StatusChanged(string status)
    {
        Dispatcher.BeginInvoke(() =>
        {
            _workerReady = status.Contains("ready", StringComparison.OrdinalIgnoreCase) ||
                status.Contains("healthy", StringComparison.OrdinalIgnoreCase) ||
                status.Contains("준비", StringComparison.Ordinal);
            SendWorkerStatus(status, _workerReady);
        });
    }

    private void SendWorkerStatus(string status, bool ready)
    {
        SendToUi(new { type = "workerStatus", status, ready });
    }

    private void SendToUi(object message)
    {
        if (!_pageReady || Browser.CoreWebView2 is null)
        {
            return;
        }

        var json = JsonSerializer.Serialize(message, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private string GetCacheUrl(string filePath)
    {
        var fullPath = Path.GetFullPath(filePath);
        var relative = Path.GetRelativePath(_cacheRoot, fullPath);
        if (relative.StartsWith("..", StringComparison.Ordinal) || Path.IsPathRooted(relative))
        {
            throw new InvalidDataException("Worker output was outside the mapped render cache.");
        }
        var urlPath = string.Join("/", relative.Split(Path.DirectorySeparatorChar).Select(Uri.EscapeDataString));
        return $"https://cache.studio10.local/{urlPath}";
    }

    private static IReadOnlyList<double> ConvertThreeToBlender(IReadOnlyList<double> position)
    {
        if (position.Count != 3 || position.Any(value => !double.IsFinite(value)))
        {
            throw new InvalidDataException("Three.js positions must contain three finite coordinates.");
        }
        return [position[0], -position[2], position[1]];
    }

    private static LightSettings ConvertThreeLightToBlender(LightSettings light)
    {
        var azimuth = DegreesToRadians(light.AzimuthDeg);
        var elevation = DegreesToRadians(light.ElevationDeg);
        var distance = light.Distance;
        var threeX = distance * Math.Cos(elevation) * Math.Sin(azimuth);
        var threeY = distance * Math.Sin(elevation);
        var threeZ = distance * Math.Cos(elevation) * Math.Cos(azimuth);
        var blenderX = threeX;
        var blenderY = -threeZ;
        var blenderZ = threeY;
        var blenderAzimuth = Math.Atan2(blenderX, -blenderY);
        var blenderElevation = Math.Asin(Math.Clamp(blenderZ / distance, -1.0, 1.0));

        return light with
        {
            AzimuthDeg = RadiansToDegrees(blenderAzimuth),
            ElevationDeg = RadiansToDegrees(blenderElevation)
        };
    }

    private static double DegreesToRadians(double value) => value * Math.PI / 180.0;
    private static double RadiansToDegrees(double value) => value * 180.0 / Math.PI;

    private void Window_Closed(object? sender, EventArgs e)
    {
        _renderCancellation?.Cancel();
        _worker.StatusChanged -= Worker_StatusChanged;
        _ = _worker.DisposeAsync();
    }

    private sealed record StagedAsset(string Path, string PreviewGlbPath, string FileName, AnimationMetadata Animation);
    private sealed record StagedHdri(string Path, string FileName);
}
