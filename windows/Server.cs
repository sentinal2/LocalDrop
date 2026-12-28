using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace LocalDropApp
{
    // Buffered reader over a network stream: reads the header block line by line,
    // then lets the caller stream the body from the same buffer.
    class BufReader
    {
        Stream s;
        byte[] buf = new byte[16384];
        int pos, len;

        public BufReader(Stream s) { this.s = s; }

        void Fill() { pos = 0; len = s.Read(buf, 0, buf.Length); if (len < 0) len = 0; }

        public int ReadByte()
        {
            if (pos >= len) { Fill(); if (len == 0) return -1; }
            return buf[pos++];
        }

        public string ReadLine()
        {
            MemoryStream ms = new MemoryStream();
            while (true)
            {
                int b = ReadByte();
                if (b < 0) return ms.Length == 0 ? null : Encoding.UTF8.GetString(ms.ToArray());
                if (b == '\n')
                {
                    byte[] a = ms.ToArray();
                    int n = a.Length;
                    if (n > 0 && a[n - 1] == '\r') n--;
                    return Encoding.UTF8.GetString(a, 0, n);
                }
                ms.WriteByte((byte)b);
                if (ms.Length > 65536) return null;
            }
        }

        public int Read(byte[] dst, int off, int cnt)
        {
            if (cnt <= 0) return 0;
            if (pos >= len)
            {
                if (cnt >= buf.Length) return s.Read(dst, off, cnt);
                Fill();
                if (len == 0) return 0;
            }
            int n = Math.Min(cnt, len - pos);
            Buffer.BlockCopy(buf, pos, dst, off, n);
            pos += n;
            return n;
        }
    }

    class HttpServer
    {
        Socket listener;
        volatile bool running;

        public int Port;

        static readonly Dictionary<string, string[]> StaticMap = BuildStaticMap();
        static readonly HashSet<string> ImageExts = new HashSet<string>(new string[] { "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic", "heif", "avif", "tif", "tiff" });
        static readonly HashSet<string> VideoExts = new HashSet<string>(new string[] { "mp4", "m4v", "mov", "webm" });
        static readonly HashSet<string> PreviewExts = BuildPreviewSet();
        static readonly Dictionary<string, string> Mime = BuildMime();
        static readonly Dictionary<string, byte[]> ResourceCache = new Dictionary<string, byte[]>();

        static HashSet<string> BuildPreviewSet()
        {
            HashSet<string> s = new HashSet<string>(ImageExts);
            s.Add("mp4"); s.Add("m4v"); s.Add("mov"); s.Add("webm");
            s.Add("pdf"); s.Add("txt"); s.Add("md"); s.Add("csv"); s.Add("json");
            s.Add("mp3"); s.Add("m4a"); s.Add("wav"); s.Add("aac"); s.Add("ogg");
            return s;
        }

        static Dictionary<string, string[]> BuildStaticMap()
        {
            Dictionary<string, string[]> m = new Dictionary<string, string[]>();
            m["/"] = new string[] { "ui_index_html", "text/html; charset=utf-8" };
            m["/index.html"] = new string[] { "ui_index_html", "text/html; charset=utf-8" };
            m["/style.css"] = new string[] { "ui_style_css", "text/css; charset=utf-8" };
            m["/app.js"] = new string[] { "ui_app_js", "text/javascript; charset=utf-8" };
            m["/manifest.webmanifest"] = new string[] { "ui_manifest_webmanifest", "application/manifest+json" };
            m["/icon.png"] = new string[] { "ui_icon_png", "image/png" };
            m["/apple-touch-icon.png"] = new string[] { "ui_apple_touch_icon_png", "image/png" };
            m["/favicon.ico"] = new string[] { "ui_icon_png", "image/png" };
            return m;
        }

        static Dictionary<string, string> BuildMime()
        {
            Dictionary<string, string> m = new Dictionary<string, string>();
            m["png"] = "image/png"; m["jpg"] = "image/jpeg"; m["jpeg"] = "image/jpeg"; m["gif"] = "image/gif";
            m["webp"] = "image/webp"; m["bmp"] = "image/bmp"; m["svg"] = "image/svg+xml";
            m["heic"] = "image/heic"; m["heif"] = "image/heif"; m["avif"] = "image/avif"; m["tif"] = "image/tiff"; m["tiff"] = "image/tiff";
            m["mp4"] = "video/mp4"; m["m4v"] = "video/mp4"; m["mov"] = "video/quicktime"; m["webm"] = "video/webm";
            m["mp3"] = "audio/mpeg"; m["m4a"] = "audio/mp4"; m["aac"] = "audio/aac"; m["wav"] = "audio/wav"; m["ogg"] = "audio/ogg";
            m["pdf"] = "application/pdf"; m["txt"] = "text/plain; charset=utf-8"; m["md"] = "text/plain; charset=utf-8";
            m["csv"] = "text/csv"; m["json"] = "application/json"; m["zip"] = "application/zip";
            m["doc"] = "application/msword";
            m["docx"] = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            m["xls"] = "application/vnd.ms-excel";
            m["xlsx"] = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            m["ppt"] = "application/vnd.ms-powerpoint";
            m["pptx"] = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            return m;
        }

        public static byte[] GetResource(string name)
        {
            lock (ResourceCache)
            {
                byte[] b;
                if (ResourceCache.TryGetValue(name, out b)) return b;
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
                {
                    if (s == null) { ResourceCache[name] = null; return null; }
                    using (MemoryStream ms = new MemoryStream())
                    {
                        byte[] tmp = new byte[16384];
                        int n;
                        while ((n = s.Read(tmp, 0, tmp.Length)) > 0) ms.Write(tmp, 0, n);
                        b = ms.ToArray();
                    }
                }
                ResourceCache[name] = b;
                return b;
            }
        }

        public bool Start(int port)
        {
            try
            {
                Socket s = new Socket(AddressFamily.InterNetworkV6, SocketType.Stream, ProtocolType.Tcp);
                s.DualMode = true;
                s.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
                s.Bind(new IPEndPoint(IPAddress.IPv6Any, port));
                s.Listen(128);
                listener = s;
                Port = port;
                running = true;
                Thread t = new Thread(AcceptLoop);
                t.IsBackground = true;
                t.Start();
                return true;
            }
            catch (Exception ex)
            {
                AppInfo.Log("listen failed on " + port + ": " + ex.Message);
                try { if (listener != null) listener.Close(); } catch { }
                listener = null;
                return false;
            }
        }

        public void Stop()
        {
            running = false;
            try { if (listener != null) listener.Close(); } catch { }
        }

        void AcceptLoop()
        {
            while (running)
            {
                Socket c = null;
                try { c = listener.Accept(); }
                catch { if (!running) break; continue; }
                ThreadPool.QueueUserWorkItem(delegate(object o) { Handle((Socket)o); }, c);
            }
        }

        // ---------- LAN IP detection ----------
        public static List<string> LanIPs()
        {
            List<string> ips = new List<string>();
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (UnicastIPAddressInformation ua in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        string ip = ua.Address.ToString();
                        if (!ips.Contains(ip)) ips.Add(ip);
                    }
                }
            }
            catch { }
            for (int i = 1; i < ips.Count; i++)
            {
                string cur = ips[i];
                int j = i - 1;
                while (j >= 0 && IpScore(ips[j]) > IpScore(cur)) { ips[j + 1] = ips[j]; j--; }
                ips[j + 1] = cur;
            }
            return ips;
        }

        static int IpScore(string ip)
        {
            if (ip.StartsWith("192.168.")) return 0;
            if (ip.StartsWith("10.")) return 1;
            if (ip.StartsWith("172."))
            {
                string[] p = ip.Split('.');
                int b;
                if (p.Length > 1 && int.TryParse(p[1], out b) && b >= 16 && b <= 31) return 2;
            }
            return 3;
        }

        // ---------- request handling ----------
        void Handle(Socket sock)
        {
            try
            {
                sock.NoDelay = true;
                using (NetworkStream ns = new NetworkStream(sock, true))
                {
                    ns.ReadTimeout = 120000;
                    ns.WriteTimeout = 120000;
                    BufReader r = new BufReader(ns);
                    string reqLine = r.ReadLine();
                    if (reqLine == null) return;
                    string[] parts = reqLine.Split(' ');
                    if (parts.Length < 3) { SendJson(ns, 400, "{\"error\":\"bad request\"}"); return; }
                    string method = parts[0].ToUpperInvariant();
                    string target = parts[1];
                    Dictionary<string, string> headers = new Dictionary<string, string>();
                    while (true)
                    {
                        string line = r.ReadLine();
                        if (line == null || line.Length == 0) break;
                        int idx = line.IndexOf(':');
                        if (idx > 0) headers[line.Substring(0, idx).Trim().ToLowerInvariant()] = line.Substring(idx + 1).Trim();
                        if (headers.Count > 200) { SendJson(ns, 400, "{\"error\":\"bad request\"}"); return; }
                    }
                    string path = target, query = "";
                    int qi = target.IndexOf('?');
                    if (qi >= 0) { path = target.Substring(0, qi); query = target.Substring(qi + 1); }
                    Route(ns, r, sock, method, path, query, headers);
                }
            }
            catch (IOException) { /* client went away */ }
            catch (ObjectDisposedException) { }
            catch (Exception ex) { AppInfo.Log("request error: " + ex.Message); }
            finally { try { sock.Close(); } catch { } }
        }

        static bool IsLocal(Socket sock)
        {
            try
            {
                IPAddress a = ((IPEndPoint)sock.RemoteEndPoint).Address;
                if (a.IsIPv4MappedToIPv6) a = a.MapToIPv4();
                return IPAddress.IsLoopback(a);
            }
            catch { return false; }
        }

        void Route(Stream ns, BufReader r, Socket sock, string method, string path, string query, Dictionary<string, string> headers)
        {
            string[] st;
            if ((method == "GET" || method == "HEAD") && StaticMap.TryGetValue(path, out st))
            {
                byte[] data = GetResource(st[0]);
                if (data == null) { SendJson(ns, 404, "{\"error\":\"not found\"}"); return; }
                WriteHead(ns, 200, st[1], data.Length, "Cache-Control: no-cache\r\n");
                if (method != "HEAD") ns.Write(data, 0, data.Length);
                return;
            }

            bool isLocal = IsLocal(sock);

            // Public info; full details only for requests from this PC.
            if (method == "GET" && path == "/api/info")
            {
                if (!isLocal) { SendJson(ns, 200, "{\"app\":\"LocalDrop\",\"version\":\"1.0.0\"}"); return; }
                StringBuilder sb = new StringBuilder();
                sb.Append("{\"app\":\"LocalDrop\",\"version\":\"1.0.0\",\"full\":true,\"ips\":[");
                List<string> ips = LanIPs();
                for (int i = 0; i < ips.Count; i++) { if (i > 0) sb.Append(','); sb.Append(JsonStr(ips[i])); }
                sb.Append("],\"port\":").Append(Port);
                sb.Append(",\"key\":").Append(JsonStr(AppInfo.Key));
                sb.Append(",\"hostname\":").Append(JsonStr(Environment.MachineName));
                sb.Append(",\"sharedDir\":").Append(JsonStr(AppInfo.SharedDir)).Append('}');
                SendJson(ns, 200, sb.ToString());
                return;
            }

            string key = QueryParam(query, "k");
            if (string.IsNullOrEmpty(key)) { string hk; if (headers.TryGetValue("x-localdrop-key", out hk)) key = hk; }
            if (!SafeEqual(key, AppInfo.Key)) { SendJson(ns, 401, "{\"error\":\"unauthorized\"}"); return; }

            if (method == "GET" && path == "/api/ping") { SendJson(ns, 200, "{\"ok\":true}"); return; }

            if (method == "GET" && path == "/api/list") { SendJson(ns, 200, ListFilesJson()); return; }

            if (method == "PUT" && path.StartsWith("/api/upload/"))
            {
                HandleUpload(ns, r, path.Substring(12), headers);
                return;
            }

            if ((method == "GET" || method == "HEAD") && (path.StartsWith("/f/") || path.StartsWith("/v/")))
            {
                string name = TryDecode(path.Substring(3));
                if (name == null) { SendJson(ns, 400, "{\"error\":\"bad request\"}"); return; }
                SendSharedFile(ns, method, name, path.StartsWith("/v/"), headers);
                return;
            }

            if (method == "DELETE" && path.StartsWith("/api/file/"))
            {
                string raw = TryDecode(path.Substring(10));
                if (raw == null) { SendJson(ns, 400, "{\"error\":\"bad request\"}"); return; }
                string name = SanitizeName(raw);
                string p = Path.Combine(AppInfo.SharedDir, name);
                if (!File.Exists(p)) { SendJson(ns, 404, "{\"error\":\"not found\"}"); return; }
                try { File.Delete(p); } catch { SendJson(ns, 404, "{\"error\":\"not found\"}"); return; }
                SendJson(ns, 200, "{\"ok\":true}");
                return;
            }

            if (method == "GET" && path == "/api/text")
            {
                string text = "";
                try { text = File.ReadAllText(AppInfo.NoteFile, Encoding.UTF8); } catch { }
                SendJson(ns, 200, "{\"ok\":true,\"text\":" + JsonStr(text) + "}");
                return;
            }
            if (method == "PUT" && path == "/api/text")
            {
                ExpectContinue(ns, headers);
                long len = ContentLength(headers);
                if (len > 256 * 1024) { SendJson(ns, 413, "{\"error\":\"too large\"}"); return; }
                byte[] body = ReadExact(r, (int)len);
                if (body == null) return;
                File.WriteAllText(AppInfo.NoteFile, Encoding.UTF8.GetString(body), AppInfo.Utf8);
                SendJson(ns, 200, "{\"ok\":true}");
                return;
            }

            SendJson(ns, 404, "{\"error\":\"not found\"}");
        }

        // ---------- shared files ----------
        void SendSharedFile(Stream ns, string method, string name, bool inline, Dictionary<string, string> headers)
        {
            string safe = SanitizeName(name);
            string p = Path.Combine(AppInfo.SharedDir, safe);
            if (!File.Exists(p)) { SendJson(ns, 404, "{\"error\":\"not found\"}"); return; }
            FileInfo fi = new FileInfo(p);
            long size = fi.Length;
            string rangeH;
            headers.TryGetValue("range", out rangeH);
            object range = ParseRange(rangeH, size);
            if (range is string)
            {
                WriteHead(ns, 416, "text/plain", 0, "Content-Range: bytes */" + size + "\r\n");
                return;
            }
            string extra = "Accept-Ranges: bytes\r\nContent-Disposition: " + ContentDisposition(safe, inline) + "\r\nCache-Control: no-cache\r\n";
            long start = 0, end = size - 1;
            if (range != null)
            {
                long[] rr = (long[])range;
                start = rr[0]; end = rr[1];
                extra += "Content-Range: bytes " + start + "-" + end + "/" + size + "\r\n";
            }
            long len = end - start + 1;
            if (len < 0) len = 0;
            WriteHead(ns, range != null ? 206 : 200, MimeOf(safe), len, extra);
            if (method == "HEAD" || len == 0) return;
            using (FileStream fs = new FileStream(p, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                fs.Seek(start, SeekOrigin.Begin);
                byte[] buf = new byte[65536];
                long left = len;
                while (left > 0)
                {
                    int want = (int)Math.Min(buf.Length, left);
                    int n = fs.Read(buf, 0, want);
                    if (n <= 0) break;
                    ns.Write(buf, 0, n);
                    left -= n;
                }
            }
        }

        string ListFilesJson()
        {
            StringBuilder sb = new StringBuilder("{\"ok\":true,\"files\":[");
            try
            {
                List<FileInfo> infos = new List<FileInfo>();
                foreach (string p in Directory.GetFiles(AppInfo.SharedDir))
                {
                    string n = Path.GetFileName(p);
                    if (n.StartsWith(".")) continue;
                    try { infos.Add(new FileInfo(p)); } catch { }
                }
                infos.Sort(delegate(FileInfo a, FileInfo b) { return b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc); });
                DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
                bool first = true;
                foreach (FileInfo fi in infos)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    string ext = GetExt(fi.Name);
                    sb.Append("{\"name\":").Append(JsonStr(fi.Name));
                    sb.Append(",\"size\":").Append(fi.Length);
                    sb.Append(",\"mtime\":").Append((long)(fi.LastWriteTimeUtc - epoch).TotalMilliseconds);
                    sb.Append(",\"isImage\":").Append(ImageExts.Contains(ext) ? "true" : "false");
                    sb.Append(",\"isVideo\":").Append(VideoExts.Contains(ext) ? "true" : "false");
                    sb.Append(",\"previewable\":").Append(PreviewExts.Contains(ext) ? "true" : "false");
                    sb.Append('}');
                }
            }
            catch (Exception ex) { AppInfo.Log("list error: " + ex.Message); }
            sb.Append("]}");
            return sb.ToString();
        }

        static string UniqueName(string name)
        {
            string ext = Path.GetExtension(name);
            string stem = name.Substring(0, name.Length - ext.Length);
            string candidate = name;
            for (int i = 1; File.Exists(Path.Combine(AppInfo.SharedDir, candidate)); i++)
                candidate = stem + " (" + i + ")" + ext;
            return candidate;
        }

        void HandleUpload(Stream ns, BufReader r, string rawName, Dictionary<string, string> headers)
        {
            string decoded = TryDecode(rawName);
            if (decoded == null) { SendJson(ns, 400, "{\"error\":\"bad request\"}"); return; }
            string name = SanitizeName(decoded);
            string finalName = UniqueName(name);
            string tmp = Path.Combine(AppInfo.BaseDir, ".upload-" + Guid.NewGuid().ToString("N").Substring(0, 12));
            try
            {
                ExpectContinue(ns, headers);
                long len = ContentLength(headers);
                using (FileStream fs = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    byte[] buf = new byte[65536];
                    long left = len;
                    while (left > 0)
                    {
                        int n = r.Read(buf, 0, (int)Math.Min(buf.Length, left));
                        if (n <= 0) throw new IOException("upload aborted");
                        fs.Write(buf, 0, n);
                        left -= n;
                    }
                }
                string finalPath = Path.Combine(AppInfo.SharedDir, finalName);
                if (File.Exists(finalPath)) File.Delete(finalPath);
                File.Move(tmp, finalPath);
                SendJson(ns, 200, "{\"ok\":true,\"name\":" + JsonStr(finalName) + ",\"size\":" + new FileInfo(finalPath).Length + "}");
            }
            catch (Exception ex)
            {
                AppInfo.Log("upload error: " + ex.Message);
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            }
        }

        // ---------- protocol helpers ----------
        static string SanitizeName(string raw)
        {
            string name = raw ?? "";
            name = Regex.Replace(name, @"[\\/]+", "_");
            name = Regex.Replace(name, @"[\x00-\x1f\x7f]", "");
            name = Regex.Replace(name, @"[<>:""|?*]", "_");
            name = Regex.Replace(name, @"^\.+", "");
            name = name.Trim().TrimEnd('.', ' ');
            if (name.Length == 0) name = "file";
            string ext = Path.GetExtension(name);
            string stem;
            if (ext.Length > 0 && ext.Length <= 13) stem = name.Substring(0, name.Length - ext.Length);
            else { ext = ""; stem = name; }
            if (stem.Length > 120) stem = stem.Substring(0, 120);
            name = stem + ext;
            if (Regex.IsMatch(stem, "^(con|prn|aux|nul|com[1-9]|lpt[1-9])$", RegexOptions.IgnoreCase)) name = "_" + name;
            return name;
        }

        static string TryDecode(string s)
        {
            try { return Uri.UnescapeDataString(s); } catch { return null; }
        }

        static bool SafeEqual(string a, string b)
        {
            if (a == null || b == null) return false;
            byte[] ab = Encoding.UTF8.GetBytes(a), bb = Encoding.UTF8.GetBytes(b);
            if (ab.Length != bb.Length) return false;
            int diff = 0;
            for (int i = 0; i < ab.Length; i++) diff |= ab[i] ^ bb[i];
            return diff == 0;
        }

        static string GetExt(string n)
        {
            int i = n.LastIndexOf('.');
            return i >= 0 ? n.Substring(i + 1).ToLowerInvariant() : "";
        }

        static string MimeOf(string name)
        {
            string v;
            return Mime.TryGetValue(GetExt(name), out v) ? v : "application/octet-stream";
        }

        static string JsonStr(string s)
        {
            StringBuilder sb = new StringBuilder("\"");
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.Append('"').ToString();
        }

        static string ContentDisposition(string name, bool inline)
        {
            string type = inline ? "inline" : "attachment";
            StringBuilder ascii = new StringBuilder();
            foreach (char c in name) ascii.Append(c >= 0x20 && c <= 0x7e ? (c == '"' ? '\'' : c) : '_');
            return type + "; filename=\"" + ascii + "\"; filename*=UTF-8''" + Uri.EscapeDataString(name);
        }

        // null = no range, "invalid" = unsatisfiable, long[]{start,end} otherwise
        static object ParseRange(string h, long size)
        {
            if (string.IsNullOrEmpty(h)) return null;
            Match m = Regex.Match(h.Trim(), @"^bytes=(\d*)-(\d*)$");
            if (!m.Success || (m.Groups[1].Value.Length == 0 && m.Groups[2].Value.Length == 0)) return null;
            if (m.Groups[1].Value.Length == 0)
            {
                long n;
                if (!long.TryParse(m.Groups[2].Value, out n)) return null;
                if (n == 0 || size == 0) return null;
                return new long[] { Math.Max(0, size - n), size - 1 };
            }
            long start;
            if (!long.TryParse(m.Groups[1].Value, out start)) return null;
            if (start >= size) return "invalid";
            long end = size - 1;
            if (m.Groups[2].Value.Length > 0)
            {
                long e;
                if (long.TryParse(m.Groups[2].Value, out e)) end = Math.Min(e, size - 1);
            }
            if (end < start) return "invalid";
            return new long[] { start, end };
        }

        static string QueryParam(string query, string name)
        {
            if (string.IsNullOrEmpty(query)) return null;
            foreach (string part in query.Split('&'))
            {
                int eq = part.IndexOf('=');
                string k = eq >= 0 ? part.Substring(0, eq) : part;
                if (k != name) continue;
                string v = eq >= 0 ? part.Substring(eq + 1) : "";
                v = v.Replace('+', ' ');
                return TryDecode(v) ?? v;
            }
            return null;
        }

        static void ExpectContinue(Stream ns, Dictionary<string, string> headers)
        {
            string e;
            if (headers.TryGetValue("expect", out e) && e.ToLowerInvariant().Contains("100-continue"))
            {
                byte[] b = Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
                ns.Write(b, 0, b.Length);
                ns.Flush();
            }
        }

        static long ContentLength(Dictionary<string, string> headers)
        {
            string v;
            long n;
            if (headers.TryGetValue("content-length", out v) && long.TryParse(v, out n) && n > 0) return n;
            return 0;
        }

        static byte[] ReadExact(BufReader r, int len)
        {
            byte[] body = new byte[len];
            int got = 0;
            while (got < len)
            {
                int n = r.Read(body, got, len - got);
                if (n <= 0) return null;
                got += n;
            }
            return body;
        }

        static void SendJson(Stream ns, int code, string json)
        {
            byte[] body = Encoding.UTF8.GetBytes(json);
            WriteHead(ns, code, "application/json; charset=utf-8", body.Length, "Cache-Control: no-store\r\n");
            ns.Write(body, 0, body.Length);
        }

        static void WriteHead(Stream ns, int code, string contentType, long contentLength, string extraHeaders)
        {
            StringBuilder sb = new StringBuilder(256);
            sb.Append("HTTP/1.1 ").Append(code).Append(' ').Append(StatusText(code)).Append("\r\n");
            sb.Append("Content-Type: ").Append(contentType).Append("\r\n");
            sb.Append("Content-Length: ").Append(contentLength).Append("\r\n");
            sb.Append("Connection: close\r\n");
            sb.Append("X-Content-Type-Options: nosniff\r\n");
            if (extraHeaders != null) sb.Append(extraHeaders);
            sb.Append("\r\n");
            byte[] h = Encoding.ASCII.GetBytes(sb.ToString());
            ns.Write(h, 0, h.Length);
        }

        static string StatusText(int code)
        {
            switch (code)
            {
                case 200: return "OK";
                case 206: return "Partial Content";
                case 400: return "Bad Request";
                case 401: return "Unauthorized";
                case 404: return "Not Found";
                case 413: return "Payload Too Large";
                case 416: return "Range Not Satisfiable";
                case 500: return "Internal Server Error";
                default: return "OK";
            }
        }
    }
}
