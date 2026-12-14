using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Studio10.Host.Models;

namespace Studio10.Host.Services;

internal sealed class BlenderWorkerClient : IAsyncDisposable
{
    private static readonly TimeSpan HealthInterval = TimeSpan.FromSeconds(5);
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly HttpClient _httpClient = new() { Timeout = Timeout.InfiniteTimeSpan };
    private readonly ConcurrentQueue<string> _recentWorkerErrors = new();
    private readonly object _errorLock = new();
    private Process? _process;
    private WindowsJobObject? _jobObject;
    private CancellationTokenSource? _healthCancellation;
    private Task? _healthTask;
    private Uri? _workerUri;
    private string? _blenderPath;
    private string? _workerScriptPath;
    private string? _token;
    private int _port;
    private bool _started;
    private bool _processStarted;

    public event Action<string>? StatusChanged;

    public async Task StartAsync(string workspaceRoot, CancellationToken cancellationToken = default)
    {
        if (_started)
        {
            throw new InvalidOperationException("The Blender worker has already been started.");
        }

        _blenderPath = Path.Combine(workspaceRoot, "engine", "blender", "blender.exe");
        _workerScriptPath = Path.Combine(workspaceRoot, "engine", "worker_server.py");
        if (!File.Exists(_blenderPath))
        {
            throw new FileNotFoundException("Blender 4.2+ was not found at the configured workspace path.", _blenderPath);
        }
        if (!File.Exists(_workerScriptPath))
        {
            throw new FileNotFoundException("The Blender worker script is missing.", _workerScriptPath);
        }

        _port = FindAvailablePort();
        _token = Guid.NewGuid().ToString("D");
        _workerUri = new Uri($"http://127.0.0.1:{_port}/");
        _httpClient.DefaultRequestHeaders.Add("X-Auth-Token", _token);
        await StartWorkerProcessAsync(cancellationToken);

        StartHealthChecks();
        StatusChanged?.Invoke("Blender worker is ready; health checks run every 5 seconds.");
    }

    public async Task<RenderResult> RenderAsync(
        RenderRequest request,
        CancellationToken cancellationToken = default)
    {
        if (!_started || _workerUri is null)
        {
            throw new InvalidOperationException("The Blender worker is not ready.");
        }

        var json = JsonSerializer.Serialize(request, JsonOptions);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        using var response = await _httpClient.PostAsync(
            new Uri(_workerUri, "render"),
            content,
            cancellationToken);
        var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(
                $"Worker returned HTTP {(int)response.StatusCode}: {responseBody}");
        }

        var result = JsonSerializer.Deserialize<RenderResult>(responseBody, JsonOptions)
            ?? throw new InvalidOperationException("Worker returned an empty render response.");
        if (!File.Exists(result.FilePath))
        {
            throw new FileNotFoundException("The worker reported success but the render image is missing.", result.FilePath);
        }

        return result;
    }

    public async Task<RenderProgress?> GetProgressAsync(CancellationToken cancellationToken = default)
    {
        if (!_started || _workerUri is null)
        {
            return null;
        }

        using var response = await _httpClient.GetAsync(
            new Uri(_workerUri, "progress"),
            cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            return null;
        }

        var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
        return JsonSerializer.Deserialize<RenderProgress>(responseBody, JsonOptions);
    }

    public async Task<ConvertResult> ConvertToGlbAsync(
        string sourcePath,
        string outputGlbPath,
        CancellationToken cancellationToken = default)
    {
        if (!_started || _workerUri is null)
        {
            throw new InvalidOperationException("The Blender worker is not ready yet.");
        }

        var json = JsonSerializer.Serialize(new { sourcePath, outputGlbPath }, JsonOptions);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        using var response = await _httpClient.PostAsync(
            new Uri(_workerUri, "convert"),
            content,
            cancellationToken);
        var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(
                $"Worker could not convert the 3D file (HTTP {(int)response.StatusCode}): {responseBody}");
        }
        if (!File.Exists(outputGlbPath))
        {
            throw new FileNotFoundException("The worker reported conversion success but the GLB file is missing.", outputGlbPath);
        }

        return JsonSerializer.Deserialize<ConvertResult>(responseBody, JsonOptions)
            ?? new ConvertResult(outputGlbPath, Path.GetExtension(sourcePath).TrimStart('.').ToUpperInvariant(), null);
    }

    public async Task<AnimationMetadata> InspectModelAsync(
        string sourcePath,
        CancellationToken cancellationToken = default)
    {
        if (!_started || _workerUri is null)
        {
            return new AnimationMetadata(false, 1, 1, 24, 0);
        }

        var json = JsonSerializer.Serialize(new { sourcePath }, JsonOptions);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        using var response = await _httpClient.PostAsync(
            new Uri(_workerUri, "inspect"),
            content,
            cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            return new AnimationMetadata(false, 1, 1, 24, 0);
        }

        var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
        var result = JsonSerializer.Deserialize<InspectResult>(responseBody, JsonOptions);
        return result?.Animation ?? new AnimationMetadata(false, 1, 1, 24, 0);
    }

    public async Task<AnimationRenderResult> RenderAnimationAsync(
        RenderRequest request,
        CancellationToken cancellationToken = default)
    {
        if (!_started || _workerUri is null)
        {
            throw new InvalidOperationException("The Blender worker is not ready.");
        }

        var json = JsonSerializer.Serialize(request, JsonOptions);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        using var response = await _httpClient.PostAsync(
            new Uri(_workerUri, "render-animation"),
            content,
            cancellationToken);
        var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(
                $"Worker returned HTTP {(int)response.StatusCode}: {responseBody}");
        }

        return JsonSerializer.Deserialize<AnimationRenderResult>(responseBody, JsonOptions)
            ?? throw new InvalidOperationException("Worker returned an empty animation render response.");
    }

    public async Task<bool> CancelCurrentAsync(string jobId, CancellationToken cancellationToken = default)
    {
        if (!_started || _workerUri is null)
        {
            return false;
        }

        var json = JsonSerializer.Serialize(new { jobId }, JsonOptions);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        using var response = await _httpClient.PostAsync(
            new Uri(_workerUri, "cancel"),
            content,
            cancellationToken);
        var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(
                $"Worker rejected cancellation for render {jobId} (HTTP {(int)response.StatusCode}): {responseBody}");
        }

        using var result = JsonDocument.Parse(responseBody);
        return result.RootElement.GetProperty("accepted").GetBoolean();
    }

    public async Task RestartAfterCancellationAsync(CancellationToken cancellationToken = default)
    {
        if (!_started)
        {
            return;
        }

        StatusChanged?.Invoke("Blender worker restarting after render cancellation.");
        _started = false;
        await StopHealthChecksAsync();
        await StopWorkerAsync();
        try
        {
            await StartWorkerProcessAsync(cancellationToken);
            StartHealthChecks();
            StatusChanged?.Invoke("Blender worker is ready; health checks run every 5 seconds.");
        }
        catch (Exception exception)
        {
            StatusChanged?.Invoke($"Blender worker restart failed: {exception.Message}");
            throw;
        }
    }

    private async Task StartWorkerProcessAsync(CancellationToken cancellationToken)
    {
        var blenderPath = _blenderPath
            ?? throw new InvalidOperationException("The Blender executable path has not been configured.");
        var workerScriptPath = _workerScriptPath
            ?? throw new InvalidOperationException("The Blender worker script path has not been configured.");
        var token = _token
            ?? throw new InvalidOperationException("The worker authentication token has not been configured.");

        var jobObject = new WindowsJobObject();
        _jobObject = jobObject;
        var startInfo = new ProcessStartInfo
        {
            FileName = blenderPath,
            WorkingDirectory = Path.GetDirectoryName(blenderPath)!,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        startInfo.ArgumentList.Add("--background");
        startInfo.ArgumentList.Add("--factory-startup");
        startInfo.ArgumentList.Add("--python");
        startInfo.ArgumentList.Add(workerScriptPath);
        startInfo.ArgumentList.Add("--");
        startInfo.ArgumentList.Add("--port");
        startInfo.ArgumentList.Add(_port.ToString(System.Globalization.CultureInfo.InvariantCulture));
        startInfo.ArgumentList.Add("--token");
        startInfo.ArgumentList.Add(token);

        _process = new Process { StartInfo = startInfo, EnableRaisingEvents = true };
        _process.OutputDataReceived += (_, args) =>
        {
            if (args.Data is not null)
            {
                Debug.WriteLine($"Blender: {args.Data}");
            }
        };
        _process.ErrorDataReceived += (_, args) =>
        {
            if (args.Data is not null)
            {
                AddWorkerError(args.Data);
                Debug.WriteLine($"Blender error: {args.Data}");
            }
        };

        try
        {
            if (!_process.Start())
            {
                throw new InvalidOperationException("Blender did not start.");
            }

            _processStarted = true;
            _process.BeginOutputReadLine();
            _process.BeginErrorReadLine();
            jobObject.Assign(_process);
            await WaitForHealthAsync(cancellationToken);
        }
        catch
        {
            await StopWorkerAsync();
            throw;
        }
    }

    public async ValueTask DisposeAsync()
    {
        await StopHealthChecksAsync();
        _started = false;
        await StopWorkerAsync();
        _httpClient.Dispose();
    }

    private void StartHealthChecks()
    {
        _started = true;
        _healthCancellation = new CancellationTokenSource();
        _healthTask = RunHealthChecksAsync(_healthCancellation.Token);
    }

    private async Task StopHealthChecksAsync()
    {
        if (_healthCancellation is not null)
        {
            await _healthCancellation.CancelAsync();
        }

        if (_healthTask is not null)
        {
            try
            {
                await _healthTask;
            }
            catch (OperationCanceledException)
            {
            }
        }

        _healthCancellation?.Dispose();
        _healthCancellation = null;
        _healthTask = null;
    }

    private async Task WaitForHealthAsync(CancellationToken cancellationToken)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (_process is { HasExited: true })
            {
                throw new InvalidOperationException(
                    $"Blender exited during startup (code {_process.ExitCode}).{GetRecentWorkerErrors()}");
            }

            try
            {
                using var response = await _httpClient.GetAsync(
                    new Uri(_workerUri!, "health"),
                    cancellationToken);
                if (response.IsSuccessStatusCode)
                {
                    return;
                }
            }
            catch (HttpRequestException)
            {
            }
            catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
            }

            await Task.Delay(TimeSpan.FromMilliseconds(250), cancellationToken);
        }

        throw new TimeoutException($"Blender worker did not become healthy within 30 seconds.{GetRecentWorkerErrors()}");
    }

    private async Task RunHealthChecksAsync(CancellationToken cancellationToken)
    {
        while (true)
        {
            await Task.Delay(HealthInterval, cancellationToken).ConfigureAwait(false);
            if (_process is { HasExited: true })
            {
                StatusChanged?.Invoke($"Blender worker exited (code {_process.ExitCode}).{GetRecentWorkerErrors()}");
                return;
            }

            try
            {
                using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                timeoutCts.CancelAfter(TimeSpan.FromSeconds(5));
                using var response = await _httpClient.GetAsync(
                    new Uri(_workerUri!, "health"),
                    timeoutCts.Token).ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                {
                    StatusChanged?.Invoke($"Blender worker health check failed (HTTP {(int)response.StatusCode}).");
                    continue;
                }

                StatusChanged?.Invoke("Blender worker healthy.");
            }
            catch (HttpRequestException exception)
            {
                StatusChanged?.Invoke($"Blender worker health check failed: {exception.Message}");
            }
            catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                StatusChanged?.Invoke("Blender worker health check timed out.");
            }
        }
    }

    private async Task StopWorkerAsync()
    {
        _jobObject?.Dispose();
        _jobObject = null;
        if (_process is not null)
        {
            if (_processStarted && !_process.HasExited)
            {
                await _process.WaitForExitAsync();
            }
            _process.Dispose();
            _process = null;
            _processStarted = false;
        }
    }

    private void AddWorkerError(string line)
    {
        lock (_errorLock)
        {
            _recentWorkerErrors.Enqueue(line);
            while (_recentWorkerErrors.Count > 20)
            {
                _recentWorkerErrors.TryDequeue(out _);
            }
        }
    }

    private string GetRecentWorkerErrors()
    {
        lock (_errorLock)
        {
            var lines = _recentWorkerErrors.ToArray();
            return lines.Length == 0 ? string.Empty : $" Recent Blender output: {string.Join(" | ", lines)}";
        }
    }

    private static int FindAvailablePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }
}
