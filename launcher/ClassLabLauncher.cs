using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("ClassLab\u00B7Physics 物理实验室")]
[assembly: AssemblyDescription("ClassLab\u00B7Physics 物理实验室（原生 WebView2 窗口）")]
[assembly: AssemblyProduct("ClassLab\u00B7Physics")]
[assembly: AssemblyCompany("WalesLiao")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: AssemblyInformationalVersion("1.0.0")]

namespace ClassLabPhysicsLauncher
{
    internal static class Program
    {
        private const string AppName = "ClassLab\u00B7Physics 物理实验室";

        internal static void LogLine(string message)
        {
            string path = Environment.GetEnvironmentVariable("CLAB_LAUNCHER_LOG");
            if (string.IsNullOrEmpty(path)) return;
            try { File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " " + message + Environment.NewLine); }
            catch { /* diagnostics must never break startup */ }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string indexPath = Path.Combine(baseDir, "index.html");
                LogLine("WebView2 launcher start baseDir=" + baseDir + " is64=" + Environment.Is64BitProcess);
                if (!File.Exists(indexPath))
                {
                    MessageBox.Show("未找到 index.html，请保持程序文件夹完整。", AppName,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }

                string url = new Uri(indexPath).AbsoluteUri;
                if (args.Length > 0 && !string.IsNullOrWhiteSpace(args[0]))
                {
                    string file = args[0].Trim().Trim('"');
                    if (File.Exists(file) && file.EndsWith(".clab", StringComparison.OrdinalIgnoreCase))
                    {
                        url += "?open=" + Uri.EscapeDataString(Path.GetFullPath(file));
                    }
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(baseDir, url));
                return 0;
            }
            catch (Exception ex)
            {
                LogLine("fatal " + ex.ToString());
                MessageBox.Show("启动失败：" + ex.Message, AppName,
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 3;
            }
        }

        internal static string AppTitle { get { return AppName; } }
    }

    internal sealed class MainForm : Form
    {
        private readonly string baseDir;
        private readonly string indexUrl;
        private readonly WebView2 webView;
        private CoreWebView2Environment webEnv;
        private bool initialized;

        private static void LogLine(string message)
        {
            Program.LogLine(message);
        }

        public MainForm(string baseDir, string indexUrl)
        {
            this.baseDir = baseDir;
            this.indexUrl = indexUrl;
            Text = Program.AppTitle;
            AutoScaleMode = AutoScaleMode.None;
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            Width = Math.Max(900, (int)(wa.Width * 0.86));
            Height = Math.Max(600, (int)(wa.Height * 0.86));
            MinimumSize = new Size(900, 600);
            StartPosition = FormStartPosition.CenterScreen;
            WindowState = FormWindowState.Maximized;
            BackColor = Color.FromArgb(11, 18, 32);
            ShowIcon = true;
            ShowInTaskbar = true;
            try { Icon = new Icon(Path.Combine(baseDir, "assets", "logo.ico")); }
            catch { /* default icon if resource missing */ }

            webView = new WebView2();
            webView.Dock = DockStyle.Fill;
            try { webView.DefaultBackgroundColor = Color.FromArgb(11, 18, 32); } catch { }
            Controls.Add(webView);

            AllowDrop = true;
            DragEnter += OnDragEnter;
            DragDrop += OnDragDrop;
            Shown += async delegate { await InitializeWebViewAsync(); };
            FormClosed += delegate { try { webView.Dispose(); } catch { } };
        }

        private async Task InitializeWebViewAsync()
        {
            try
            {
                string extra = Environment.GetEnvironmentVariable("CLAB_WEBVIEW2_ARGS") ?? "";
                string browserArgs = "--allow-file-access-from-files";
                if (!string.IsNullOrWhiteSpace(extra)) browserArgs += " " + extra;
                LogLine("init webview args=" + browserArgs);

                // Prefer portable data next to exe; fall back to LocalAppData.
                string explicitProfile = Environment.GetEnvironmentVariable("CLAB_PROFILE");
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string[] candidates = string.IsNullOrWhiteSpace(explicitProfile)
                    ? new string[]
                    {
                        Path.Combine(baseDir, "webview-data"),
                        Path.Combine(local, "ClassLab-Physics", "WebView2")
                    }
                    : new string[] { explicitProfile };

                Exception last = null;
                foreach (string folder in candidates)
                {
                    try
                    {
                        Directory.CreateDirectory(folder);
                        LogLine("init try userDataFolder=" + folder);
                        CoreWebView2EnvironmentOptions options = new CoreWebView2EnvironmentOptions(browserArgs);
                        CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, folder, options);
                        await webView.EnsureCoreWebView2Async(env);
                        webEnv = env;
                        last = null;
                        break;
                    }
                    catch (Exception ex)
                    {
                        last = ex;
                        LogLine("init failed " + folder + " : " + ex.Message);
                    }
                }
                if (last != null) throw last;

                CoreWebView2 core = webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = true;
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
                {
                    e.Handled = true;
                    OpenExternalUrl(e.Uri);
                };
                core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
                {
                    string target = e.Uri ?? "";
                    if (!target.StartsWith("file:", StringComparison.OrdinalIgnoreCase) &&
                        !target.StartsWith("about:", StringComparison.OrdinalIgnoreCase) &&
                        !target.StartsWith("edge:", StringComparison.OrdinalIgnoreCase))
                    {
                        // Links without target="_blank" must also leave the embedded page.
                        e.Cancel = true;
                        OpenExternalUrl(target);
                    }
                };
                core.DocumentTitleChanged += delegate
                {
                    // Keep the native window/taskbar identity even if the page title is changed by a document.
                    if (string.IsNullOrEmpty(Text)) Text = Program.AppTitle;
                };
                // Use CoreWebView2.Navigate(string): new Uri(fileUrlWithQuery) on Windows encodes
                // the '?' as %3F (file URI query is treated as part of the path by .NET Uri).
                core.Navigate(indexUrl);
                initialized = true;
                LogLine("navigate " + indexUrl);
            }
            catch (Exception ex)
            {
                LogLine("init fatal " + ex.ToString());
                MessageBox.Show(
                    "无法启动内嵌 WebView2 页面：\n" + ex.Message +
                    "\n\n请确认系统已安装 Microsoft Edge WebView2 Runtime。",
                    Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }

        private void OpenExternalUrl(string uri)
        {
            Program.LogLine("open external url=" + uri);
            if (string.IsNullOrWhiteSpace(uri)) return;
            try
            {
                // Open an owned WebView2 window inside this app. This is reliable even when the
                // OS default-browser association is blocked for the current process.
                if (webEnv != null)
                {
                    LinkWindow link = new LinkWindow(webEnv, uri, Icon);
                    link.Show(this);
                    Program.LogLine("link window shown");
                    return;
                }
            }
            catch (Exception ex)
            {
                Program.LogLine("link window failed " + ex.Message);
            }
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(uri);
                psi.UseShellExecute = true;
                Process.Start(psi);
                Program.LogLine("external url launched via default browser");
            }
            catch (Exception ex)
            {
                Program.LogLine("open external failed " + ex.Message);
            }
        }

        private void OnDragEnter(object sender, DragEventArgs e)
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop)) e.Effect = DragDropEffects.Copy;
        }

        private void OnDragDrop(object sender, DragEventArgs e)
        {
            try
            {
                string[] files = e.Data.GetData(DataFormats.FileDrop) as string[];
                if (files == null || files.Length == 0) return;
                string file = files[0];
                if (!file.EndsWith(".clab", StringComparison.OrdinalIgnoreCase))
                {
                    MessageBox.Show("请拖入 ClassLab 实验源文件（.clab）。", Program.AppTitle,
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }
                if (!initialized || webView.CoreWebView2 == null) return;
                webView.CoreWebView2.Navigate(indexUrl + "?open=" + Uri.EscapeDataString(Path.GetFullPath(file)));
            }
            catch (Exception ex)
            {
                Program.LogLine("drop failed " + ex.ToString());
                MessageBox.Show("打开文件失败：" + ex.Message, Program.AppTitle,
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    /// <summary>In-app external link window: keeps taskbar identity while showing GitHub pages.</summary>
    internal sealed class LinkWindow : Form
    {
        private readonly CoreWebView2Environment environment;
        private readonly string targetUrl;
        private readonly WebView2 view;

        public LinkWindow(CoreWebView2Environment environment, string targetUrl, Icon icon)
        {
            this.environment = environment;
            this.targetUrl = targetUrl;
            Text = "ClassLab·Physics · 外部链接";
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            Width = Math.Max(900, (int)(wa.Width * 0.72));
            Height = Math.Max(600, (int)(wa.Height * 0.78));
            StartPosition = FormStartPosition.CenterParent;
            WindowState = FormWindowState.Maximized;
            ShowIcon = true;
            ShowInTaskbar = true;
            BackColor = Color.FromArgb(11, 18, 32);
            try { Icon = icon; } catch { }
            view = new WebView2();
            view.Dock = DockStyle.Fill;
            Controls.Add(view);
            Shown += async delegate { await InitializeAsync(); };
            FormClosed += delegate { try { view.Dispose(); } catch { } };
        }

        private async Task InitializeAsync()
        {
            try
            {
                await view.EnsureCoreWebView2Async(environment);
                CoreWebView2 core = view.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
                {
                    e.Handled = true;
                    core.Navigate(e.Uri);
                };
                core.DocumentTitleChanged += delegate
                {
                    if (!string.IsNullOrEmpty(core.DocumentTitle)) Text = core.DocumentTitle + " — ClassLab·Physics";
                };
                core.Navigate(targetUrl);
                Program.LogLine("link window navigate " + targetUrl);
            }
            catch (Exception ex)
            {
                Program.LogLine("link window init failed " + ex.Message);
                MessageBox.Show("无法打开链接窗口：\n" + ex.Message, Program.AppTitle,
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }
    }
}
