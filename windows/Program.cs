using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace LocalDropApp
{
    static class AppInfo
    {
        public const string Name = "LocalDrop";
        public const string Version = "1.0.0";
        public static readonly string BaseDir = Path.GetDirectoryName(Application.ExecutablePath);
        public static readonly string SharedDir;
        public static readonly string ConfigFile;
        public static readonly string NoteFile;
        public static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
        public static string Key = "";
        public static int Port = 0;
        public static volatile bool LogEnabled;

        static AppInfo()
        {
            SharedDir = Path.Combine(BaseDir, "shared");
            ConfigFile = Path.Combine(BaseDir, "config.json");
            NoteFile = Path.Combine(BaseDir, ".note.txt");
        }

        public static void Log(string s)
        {
            if (!LogEnabled) return;
            try
            {
                File.AppendAllText(Path.Combine(BaseDir, "localdrop.log"),
                    DateTime.Now.ToString("HH:mm:ss") + " " + s + "\r\n", Utf8);
            }
            catch { }
        }
    }

    static class Config
    {
        public static string Key = "";
        public static int LastPort = 0;

        public static void Load()
        {
            string raw = "";
            try { if (File.Exists(AppInfo.ConfigFile)) raw = File.ReadAllText(AppInfo.ConfigFile); } catch { }
            Match m = Regex.Match(raw, "\"key\"\\s*:\\s*\"([A-Za-z0-9]{4,12})\"");
            Key = m.Success ? m.Groups[1].Value.ToUpperInvariant() : "";
            int p = 0;
            LastPort = 0;
            Match mp = Regex.Match(raw, "\"port\"\\s*:\\s*(\\d{2,5})");
            if (mp.Success && int.TryParse(mp.Groups[1].Value, out p) && p > 0 && p < 65536) LastPort = p;

            if (!Regex.IsMatch(Key, "^[A-Z0-9]{4,12}$"))
            {
                const string alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
                byte[] bytes = new byte[8];
                using (System.Security.Cryptography.RNGCryptoServiceProvider rng = new System.Security.Cryptography.RNGCryptoServiceProvider())
                    rng.GetBytes(bytes);
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 6; i++) sb.Append(alphabet[bytes[i] % alphabet.Length]);
                Key = sb.ToString();
            }
            AppInfo.Key = Key;
        }

        public static void Save()
        {
            try
            {
                File.WriteAllText(AppInfo.ConfigFile,
                    "{\n  \"key\": \"" + Key + "\",\n  \"port\": " + (LastPort > 0 ? LastPort : 5323) + "\n}\n",
                    AppInfo.Utf8);
            }
            catch { }
        }
    }

    class TrayApp : ApplicationContext
    {
        NotifyIcon icon;
        HttpServer server;
        bool disposed;

        public TrayApp(HttpServer server)
        {
            this.server = server;

            ContextMenuStrip menu = new ContextMenuStrip();
            ToolStripMenuItem open = new ToolStripMenuItem("Open LocalDrop");
            open.Font = new Font(open.Font, FontStyle.Bold);
            open.Click += delegate { Program.OpenDashboard(AppInfo.Port, AppInfo.Key); };
            ToolStripMenuItem copy = new ToolStripMenuItem("Copy link for phone");
            copy.Click += delegate { CopyPhoneLink(); };
            ToolStripMenuItem folder = new ToolStripMenuItem("Open shared folder");
            folder.Click += delegate { try { Process.Start("explorer.exe", AppInfo.SharedDir); } catch { } };
            ToolStripMenuItem exit = new ToolStripMenuItem("Exit");
            exit.Click += delegate { ExitApp(); };
            menu.Items.Add(open);
            menu.Items.Add(copy);
            menu.Items.Add(folder);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exit);

            icon = new NotifyIcon();
            icon.Icon = LoadTrayIcon();
            icon.Text = "LocalDrop - share files over Wi-Fi";
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += delegate { Program.OpenDashboard(AppInfo.Port, AppInfo.Key); };
            icon.Visible = true;

            List<string> ips = HttpServer.LanIPs();
            if (ips.Count > 0)
            {
                icon.ShowBalloonTip(6000, "LocalDrop is running",
                    "On your iPhone/iPad (same Wi-Fi): http://" + ips[0] + ":" + AppInfo.Port + "/#" + AppInfo.Key,
                    ToolTipIcon.Info);
            }
            else
            {
                icon.ShowBalloonTip(6000, "LocalDrop is running",
                    "Open http://localhost:" + AppInfo.Port + " on this PC", ToolTipIcon.Info);
            }
        }

        void CopyPhoneLink()
        {
            List<string> ips = HttpServer.LanIPs();
            string url = ips.Count > 0
                ? "http://" + ips[0] + ":" + AppInfo.Port + "/#" + AppInfo.Key
                : "http://localhost:" + AppInfo.Port + "/#" + AppInfo.Key;
            try
            {
                Clipboard.SetText(url);
                icon.ShowBalloonTip(2500, "Link copied", url, ToolTipIcon.None);
            }
            catch { }
        }

        void ExitApp()
        {
            try { server.Stop(); } catch { }
            DisposeTray();
            ExitThread();
        }

        public void DisposeTray()
        {
            if (disposed) return;
            disposed = true;
            try { icon.Visible = false; icon.Dispose(); } catch { }
        }

        static Icon LoadTrayIcon()
        {
            try
            {
                byte[] ico = HttpServer.GetResource("ui_icon_ico");
                if (ico != null) return new Icon(new MemoryStream(ico), new Size(16, 16));
            }
            catch { }
            try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            return SystemIcons.Application;
        }
    }

    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            bool noOpen = false, log = false;
            int portArg = 0;
            foreach (string a in args)
            {
                if (a == "--no-open") noOpen = true;
                else if (a == "--log") log = true;
                else if (a.StartsWith("--port=")) int.TryParse(a.Substring(7), out portArg);
            }
            AppInfo.LogEnabled = log;
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e) { AppInfo.Log("unhandled: " + e.ExceptionObject); };
            try { Config.Load(); } catch { }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, "LocalDrop.SingleInstance.{8f2a6c1e-4b7d-4c9a-9e2f-1a5b7c3d9e01}", out createdNew))
            {
                if (!createdNew)
                {
                    // Already running: just open the dashboard in the browser.
                    int p = Config.LastPort > 0 ? Config.LastPort : 5323;
                    if (!noOpen) OpenDashboard(p, Config.Key);
                    return;
                }

                Application.EnableVisualStyles();
                Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { AppInfo.Log("ui exception: " + e.Exception); };
                Application.SetCompatibleTextRenderingDefault(false);
                TrayApp tray = null;
                HttpServer server = null;
                try
                {
                    Directory.CreateDirectory(AppInfo.SharedDir);
                    int want = portArg > 0 ? portArg : 5323;

                    // If another LocalDrop (e.g. the legacy Node version) already serves the port, just open it.
                    string probeKey;
                    if (ProbeLocalDrop(want, out probeKey))
                    {
                        if (!noOpen) OpenDashboard(want, string.IsNullOrEmpty(probeKey) ? Config.Key : probeKey);
                        return;
                    }

                    server = new HttpServer();
                    int bound = -1;
                    for (int i = 0; i < 20 && bound < 0; i++)
                    {
                        if (server.Start(want + i)) bound = want + i;
                    }
                    if (bound < 0)
                    {
                        MessageBox.Show("Ports " + want + "-" + (want + 19) + " are all in use.\r\nFree one and try again.",
                            AppInfo.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    AppInfo.Port = bound;
                    Config.LastPort = bound;
                    Config.Save();
                    AppInfo.Log("listening on port " + bound);

                    if (!noOpen) OpenDashboard(bound, AppInfo.Key);

                    tray = new TrayApp(server);
                    Application.Run(tray);

                    server.Stop();
                    tray.DisposeTray();
                }
                catch (Exception ex)
                {
                    AppInfo.Log("fatal: " + ex);
                    try { if (server != null) server.Stop(); } catch { }
                    try { if (tray != null) tray.DisposeTray(); } catch { }
                    MessageBox.Show("LocalDrop failed to start:\n" + ex.Message,
                        AppInfo.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            }
        }

        public static void OpenDashboard(int port, string key)
        {
            try
            {
                string url = "http://localhost:" + port + "/" + (string.IsNullOrEmpty(key) ? "" : "#" + key);
                Process.Start(new ProcessStartInfo(url));
            }
            catch (Exception ex) { AppInfo.Log("open browser failed: " + ex.Message); }
        }

        // Quick HTTP probe: is a LocalDrop already answering on 127.0.0.1:port?
        static bool ProbeLocalDrop(int port, out string key)
        {
            key = null;
            try
            {
                using (TcpClient c = new TcpClient())
                {
                    IAsyncResult ar = c.BeginConnect("127.0.0.1", port, null, null);
                    if (!ar.AsyncWaitHandle.WaitOne(300)) return false;
                    c.EndConnect(ar);
                    c.ReceiveTimeout = 700;
                    c.SendTimeout = 700;
                    using (NetworkStream ns = c.GetStream())
                    {
                        byte[] req = Encoding.ASCII.GetBytes("GET /api/info HTTP/1.0\r\nHost: localhost\r\n\r\n");
                        ns.Write(req, 0, req.Length);
                        using (StreamReader sr = new StreamReader(ns, Encoding.UTF8))
                        {
                            string all = sr.ReadToEnd();
                            if (!all.Contains("\"app\":\"LocalDrop\"")) return false;
                            Match m = Regex.Match(all, "\"key\"\\s*:\\s*\"([A-Za-z0-9]{4,12})\"");
                            if (m.Success) key = m.Groups[1].Value;
                            return true;
                        }
                    }
                }
            }
            catch { return false; }
        }
    }
}
