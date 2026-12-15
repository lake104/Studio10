using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Windows;
using System.Windows.Media;
using Microsoft.Win32;

namespace Studio10.Installer;

public partial class MainWindow : Window
{
    private const string PayloadResourceName = "Studio10.InstallPayload.zip";
    private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Studio10";
    private const string WebView2ClientGuid = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

    private readonly string _appVersion;
    private bool _isInstalling;
    private bool _isCompleted;
    private string _installedExePath = "";
    private CancellationTokenSource? _cts;

    public MainWindow()
    {
        InitializeComponent();
        var rawVer = Assembly.GetExecutingAssembly().GetName().Version;
        _appVersion = rawVer is not null ? $"{rawVer.Major}.{rawVer.Minor}.{rawVer.Build}" : "1.0.0";
        TitleText.Text = $"Studio10 v{_appVersion} 설치";
        VersionText.Text = $"v{_appVersion} · Windows x64";
        InstallPathBox.Text = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            "Studio10");
        CheckWebView2Runtime();
    }

    private void CheckWebView2Runtime()
    {
        var installed = IsWebView2Installed();
        if (installed)
        {
            WebViewStatusText.Text = "• Microsoft Edge WebView2 Runtime: 설치됨 ✓";
            WebViewStatusText.Foreground = new SolidColorBrush(Color.FromRgb(0x34, 0xD3, 0x99));
        }
        else
        {
            WebViewStatusText.Text = "• Microsoft Edge WebView2 Runtime: 미설치 (설치 완료 시 다운로드 페이지 안내)";
            WebViewStatusText.Foreground = new SolidColorBrush(Color.FromRgb(0xF5, 0xAD, 0x55));
        }
    }

    private static bool IsWebView2Installed()
    {
        var paths = new (RegistryKey Hive, string SubKey)[]
        {
            (Registry.LocalMachine, $@"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{WebView2ClientGuid}"),
            (Registry.LocalMachine, $@"SOFTWARE\Microsoft\EdgeUpdate\Clients\{WebView2ClientGuid}"),
            (Registry.CurrentUser, $@"Software\Microsoft\EdgeUpdate\Clients\{WebView2ClientGuid}"),
        };
        foreach (var (hive, subKey) in paths)
        {
            using var key = hive.OpenSubKey(subKey);
            var pv = key?.GetValue("pv") as string;
            if (!string.IsNullOrWhiteSpace(pv) && pv != "0.0.0.0")
            {
                return true;
            }
        }
        return false;
    }

    private void BrowseButton_Click(object sender, RoutedEventArgs e)
    {
        if (_isInstalling) return;
        var dialog = new OpenFolderDialog
        {
            Title = "Studio10을 설치할 폴더 선택",
            InitialDirectory = Directory.Exists(InstallPathBox.Text)
                ? InstallPathBox.Text
                : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        };
        if (dialog.ShowDialog(this) == true && !string.IsNullOrWhiteSpace(dialog.FolderName))
        {
            var chosen = dialog.FolderName.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            InstallPathBox.Text = chosen.EndsWith("Studio10", StringComparison.OrdinalIgnoreCase)
                ? chosen
                : Path.Combine(chosen, "Studio10");
        }
    }

    private void CancelButton_Click(object sender, RoutedEventArgs e)
    {
        if (_isInstalling)
        {
            _cts?.Cancel();
            StatusText.Text = "설치를 취소하는 중...";
            CancelButton.IsEnabled = false;
            return;
        }
        Close();
    }

    private async void InstallButton_Click(object sender, RoutedEventArgs e)
    {
        if (_isCompleted)
        {
            if (LaunchAfterCheck.IsChecked == true && File.Exists(_installedExePath))
            {
                Process.Start(new ProcessStartInfo(_installedExePath) { UseShellExecute = true });
            }
            Close();
            return;
        }

        var installDir = InstallPathBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(installDir) || !Path.IsPathRooted(installDir))
        {
            MessageBox.Show(this, "올바른 설치 폴더 경로를 입력해 주세요.", "Studio10 설치", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        _isInstalling = true;
        _cts = new CancellationTokenSource();
        InstallButton.IsEnabled = false;
        BrowseButton.IsEnabled = false;
        InstallPathBox.IsEnabled = false;
        DesktopShortcutCheck.IsEnabled = false;
        StartMenuCheck.IsEnabled = false;

        var createDesktop = DesktopShortcutCheck.IsChecked == true;
        var createStartMenu = StartMenuCheck.IsChecked == true;

        try
        {
            StatusText.Text = "실행 중인 Studio10 프로세스 확인 중...";
            StopRunningStudio10();

            await Task.Run(() => ExtractPayload(installDir, _cts.Token), _cts.Token);

            var exePath = Path.Combine(installDir, "Studio10.exe");
            if (!File.Exists(exePath))
            {
                throw new FileNotFoundException("설치 패키지에서 Studio10.exe를 찾을 수 없습니다.", exePath);
            }
            _installedExePath = exePath;

            StatusText.Text = "바로가기 및 프로그램 제거 항목 등록 중...";
            WriteUninstallerScript(installDir);
            RegisterUninstallEntry(installDir, exePath);
            if (createDesktop)
            {
                var desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Studio10.lnk");
                CreateShortcut(desktopLnk, exePath, installDir, "Studio10 3D Studio Renderer");
            }
            if (createStartMenu)
            {
                var startDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs", "Studio10");
                Directory.CreateDirectory(startDir);
                CreateShortcut(Path.Combine(startDir, "Studio10.lnk"), exePath, installDir, "Studio10 3D Studio Renderer");
            }

            InstallProgress.Value = 100;
            PercentText.Text = "100%";
            StatusText.Text = "설치가 완료되었습니다! (.NET 8 런타임 및 Blender 4.2 LTS 포함)";
            _isCompleted = true;
            InstallButton.Content = "완료";
            InstallButton.IsEnabled = true;
            CancelButton.Visibility = Visibility.Collapsed;

            if (!IsWebView2Installed())
            {
                var openWebView = MessageBox.Show(
                    this,
                    "Studio10 실행에 필요한 Microsoft Edge WebView2 Runtime이 감지되지 않았습니다.\n공식 다운로드 페이지를 열까요?",
                    "WebView2 Runtime 안내",
                    MessageBoxButton.YesNo,
                    MessageBoxImage.Information);
                if (openWebView == MessageBoxResult.Yes)
                {
                    Process.Start(new ProcessStartInfo("https://developer.microsoft.com/microsoft-edge/webview2/#download") { UseShellExecute = true });
                }
            }
        }
        catch (OperationCanceledException)
        {
            StatusText.Text = "설치가 취소되었습니다.";
            InstallProgress.Value = 0;
            PercentText.Text = "";
            ResetControls();
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, $"설치 중 오류가 발생했습니다.\n\n{ex.Message}", "Studio10 설치 오류", MessageBoxButton.OK, MessageBoxImage.Error);
            StatusText.Text = "설치에 실패했습니다.";
            ResetControls();
        }
        finally
        {
            _isInstalling = false;
            _cts?.Dispose();
            _cts = null;
        }
    }

    private void ResetControls()
    {
        InstallButton.IsEnabled = true;
        BrowseButton.IsEnabled = true;
        InstallPathBox.IsEnabled = true;
        DesktopShortcutCheck.IsEnabled = true;
        StartMenuCheck.IsEnabled = true;
        CancelButton.IsEnabled = true;
    }

    private static void StopRunningStudio10()
    {
        foreach (var proc in Process.GetProcessesByName("Studio10"))
        {
            try
            {
                proc.Kill(entireProcessTree: true);
                proc.WaitForExit(3000);
            }
            catch
            {
            }
        }
    }

    private void ExtractPayload(string installDir, CancellationToken ct)
    {
        var assembly = Assembly.GetExecutingAssembly();
        using var stream = assembly.GetManifestResourceStream(PayloadResourceName)
            ?? throw new InvalidOperationException("내장된 설치 페이로드(Studio10.InstallPayload.zip)를 찾을 수 없습니다.");

        Directory.CreateDirectory(installDir);
        var rootPrefix = Path.GetFullPath(installDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;

        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
        var entries = archive.Entries.Where(e => !string.IsNullOrEmpty(e.Name)).ToList();
        var total = Math.Max(1, entries.Count);
        var processed = 0;
        var lastUiTick = Environment.TickCount64;

        foreach (var entry in entries)
        {
            ct.ThrowIfCancellationRequested();
            var normalized = entry.FullName.Replace('\\', '/');
            if (Path.IsPathRooted(normalized) || normalized.Split('/').Any(s => s is "" or "." or ".."))
            {
                throw new InvalidDataException($"잘못된 압축 경로가 포함되어 있습니다: {entry.FullName}");
            }

            var targetPath = Path.GetFullPath(Path.Combine(installDir, normalized.Replace('/', Path.DirectorySeparatorChar)));
            if (!targetPath.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException($"설치 폴더 외부 경로는 허용되지 않습니다: {entry.FullName}");
            }

            Directory.CreateDirectory(Path.GetDirectoryName(targetPath)!);
            using (var src = entry.Open())
            using (var dst = new FileStream(targetPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920))
            {
                src.CopyTo(dst);
            }

            processed++;
            var now = Environment.TickCount64;
            if (now - lastUiTick >= 60 || processed == total)
            {
                lastUiTick = now;
                var pct = (double)processed / total * 100.0;
                var currentCount = processed;
                Dispatcher.BeginInvoke(() =>
                {
                    InstallProgress.Value = pct;
                    PercentText.Text = $"{(int)pct}%";
                    StatusText.Text = $"설치 파일 복사 중... ({currentCount:N0} / {total:N0})";
                });
            }
        }
    }

    private static void WriteUninstallerScript(string installDir)
    {
        var scriptPath = Path.Combine(installDir, "uninstall.ps1");
        var script = """
param([string]$InstallDir = $PSScriptRoot)
$ErrorActionPreference = "SilentlyContinue"
Add-Type -AssemblyName PresentationFramework
$answer = [System.Windows.MessageBox]::Show(
    "Studio10과 내장된 Blender 런타임을 모두 제거하시겠습니까?",
    "Studio10 제거",
    [System.Windows.MessageBoxButton]::YesNo,
    [System.Windows.MessageBoxImage]::Question)
if ($answer -ne [System.Windows.MessageBoxResult]::Yes) { exit 0 }

Get-Process -Name "Studio10" | Stop-Process -Force
Start-Sleep -Milliseconds 500
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath("DesktopDirectory")) "Studio10.lnk") -Force
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath("StartMenu")) "Programs\Studio10") -Recurse -Force
Remove-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Studio10" -Recurse -Force

$cmd = "timeout /t 2 /nobreak >nul & rmdir /s /q `"$InstallDir`""
Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $cmd -WindowStyle Hidden
[System.Windows.MessageBox]::Show("Studio10 제거가 완료되었습니다.", "Studio10 제거", [System.Windows.MessageBoxButton]::OK, [System.Windows.MessageBoxImage]::Information)
""";
        File.WriteAllText(scriptPath, script, new UTF8Encoding(encoderShouldEmitUTF8Identifier: true));
    }

    private void RegisterUninstallEntry(string installDir, string exePath)
    {
        var uninstallScript = Path.Combine(installDir, "uninstall.ps1");
        using var key = Registry.CurrentUser.CreateSubKey(UninstallRegPath);
        if (key is null) return;
        key.SetValue("DisplayName", "Studio10");
        key.SetValue("DisplayVersion", _appVersion);
        key.SetValue("Publisher", "Studio10");
        key.SetValue("InstallLocation", installDir);
        key.SetValue("DisplayIcon", exePath);
        key.SetValue("UninstallString", $"powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{uninstallScript}\"");
        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
    }

    private static void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string description)
    {
        var shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType is null) return;
        dynamic? shell = Activator.CreateInstance(shellType);
        if (shell is null) return;
        dynamic shortcut = shell.CreateShortcut(shortcutPath);
        shortcut.TargetPath = targetPath;
        shortcut.WorkingDirectory = workingDir;
        shortcut.Description = description;
        shortcut.IconLocation = $"{targetPath},0";
        shortcut.Save();
    }
}
