// MendCode Computer Use helper for Windows: the same private stdio protocol as the macOS helper (computer.swift).
// UI Automation for the tree and its own actions, SendInput for keys and the pointer, GDI for screenshots. C# 5, so the csc.exe that
// ships with the .NET Framework on every Windows builds it on first use; nothing is downloaded.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Forms = System.Windows.Forms;

class Failure : Exception {
    public Failure(string message) : base(message) { }
}

static class Native {
    public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
    [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] public static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr handle, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory, ref STARTUPINFO startup, out PROCESS_INFORMATION info);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion u; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO { public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
    [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
}

class Reference {
    public AutomationElement Element;
    public string Signature, Stable;
    public IntPtr Window;
    public int Pid;
    public bool Root, IsWindow;
}

class Step {
    public string Name, Node;
    public Dictionary<string, object> Input;
    public Reference Ref, Destination;
    public bool Stable, DestinationStable;
}

class Badge : Forms.Form {
    public Badge() {
        FormBorderStyle = Forms.FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = Forms.FormStartPosition.Manual;
        BackColor = Color.FromArgb(10, 20, 10);
        Opacity = 0.95;
        Size = new Size(104, 24);
        var area = Forms.Screen.PrimaryScreen.WorkingArea;
        Location = new System.Drawing.Point(area.Right - 120, area.Top + 8);
        var label = new Forms.Label();
        label.Text = "MendCode";
        label.ForeColor = Color.FromArgb(102, 255, 128);
        label.AutoSize = false;
        label.Dock = Forms.DockStyle.Fill;
        label.TextAlign = ContentAlignment.MiddleCenter;
        Controls.Add(label);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override Forms.CreateParams CreateParams {
        get {
            var value = base.CreateParams;
            // No activation, no taskbar button, always on top, and clicks pass through it.
            value.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008 | 0x00000020 | 0x00080000;
            return value;
        }
    }
}

static class Helper {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static bool effectStarted;
    static string lastRung = "accessibility";
    static bool cancelled;
    static void Effect() { effectStarted = true; }
    static void Fail(string message) { throw new Failure(message); }
    static string Clipped(string value) {
        if (value == null) return "";
        var text = value.Length > 256 ? value.Substring(0, 256) : value;
        if (text.Length > 0 && char.IsHighSurrogate(text[text.Length - 1])) text = text.Substring(0, text.Length - 1);
        return text.Replace('\n', ' ').Replace('\r', ' ').Replace('\t', ' ');
    }
    static string Str(Dictionary<string, object> map, string key) { object value; return map != null && map.TryGetValue(key, out value) ? value as string : null; }
    static int Int(Dictionary<string, object> map, string key, int fallback) {
        object value;
        if (map == null || !map.TryGetValue(key, out value) || value == null) return fallback;
        try { return Convert.ToInt32(value); } catch { return fallback; }
    }
    static Dictionary<string, object> Map(Dictionary<string, object> map, string key) { object value; return map != null && map.TryGetValue(key, out value) ? value as Dictionary<string, object> : null; }
    static Dictionary<string, object> Rect(double x, double y, double width, double height) {
        return new Dictionary<string, object> { { "x", x }, { "y", y }, { "width", width }, { "height", height } };
    }

    // ------------------------------------------------------------ processes and windows

    static string ImagePath(int pid) {
        var handle = Native.OpenProcess(0x1000, false, (uint)pid);
        if (handle == IntPtr.Zero) return "";
        try {
            var name = new StringBuilder(1024);
            int size = name.Capacity;
            return Native.QueryFullProcessImageName(handle, 0, name, ref size) ? name.ToString() : "";
        } finally { Native.CloseHandle(handle); }
    }
    static bool Alive(int pid) {
        var handle = Native.OpenProcess(0x1000, false, (uint)pid);
        if (handle == IntPtr.Zero) return false;
        try { uint code; return Native.GetExitCodeProcess(handle, out code) && code == 259; } finally { Native.CloseHandle(handle); }
    }
    /** A stable name for an app on Windows: its executable's file name, such as notepad.exe. */
    static string BundleID(int pid) { return Path.GetFileName(ImagePath(pid)).ToLowerInvariant(); }
    static string AppName(int pid) {
        var path = ImagePath(pid);
        try {
            var info = FileVersionInfo.GetVersionInfo(path);
            if (!string.IsNullOrEmpty(info.FileDescription)) return Clipped(info.FileDescription);
        } catch { }
        return Clipped(Path.GetFileNameWithoutExtension(path));
    }
    static int RawPid(IntPtr hwnd) { uint pid; Native.GetWindowThreadProcessId(hwnd, out pid); return (int)pid; }
    /** Store apps draw inside ApplicationFrameHost: their window belongs to the app process that owns its core window. */
    static int WindowPid(IntPtr hwnd) {
        int pid = RawPid(hwnd);
        if (!BundleID(pid).Equals("applicationframehost.exe")) return pid;
        int inner = pid;
        Native.EnumChildWindows(hwnd, delegate(IntPtr child, IntPtr _) { int owner = RawPid(child); if (owner != pid) { inner = owner; return false; } return true; }, IntPtr.Zero);
        return inner;
    }
    static string WindowTitle(IntPtr hwnd) { var text = new StringBuilder(512); Native.GetWindowText(hwnd, text, text.Capacity); return Clipped(text.ToString()); }
    static bool AppWindow(IntPtr hwnd) {
        if (!Native.IsWindowVisible(hwnd)) return false;
        int exStyle = Native.GetWindowLong(hwnd, -20);
        if ((exStyle & 0x00000080) != 0) return false;
        int cloaked;
        if (Native.DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
        Native.RECT rect;
        if (!Native.GetWindowRect(hwnd, out rect) || rect.Right - rect.Left <= 0 || rect.Bottom - rect.Top <= 0) return false;
        return WindowTitle(hwnd).Length > 0;
    }
    /** Top-level windows from the top of the z-order down. */
    static List<IntPtr> TopWindows() {
        var result = new List<IntPtr>();
        Native.EnumWindows(delegate(IntPtr hwnd, IntPtr _) { if (AppWindow(hwnd)) result.Add(hwnd); return true; }, IntPtr.Zero);
        return result;
    }
    static List<IntPtr> AppWindows(int pid) { return TopWindows().Where(w => WindowPid(w) == pid).ToList(); }
    /** The app's own focused window: its highest window that is not minimized, as macOS keeps one per app. */
    static IntPtr FocusWindow(int pid) {
        foreach (var hwnd in AppWindows(pid)) if (!Native.IsIconic(hwnd)) return hwnd;
        return IntPtr.Zero;
    }
    static Dictionary<string, object> Bounds(IntPtr hwnd) {
        Native.RECT rect;
        if (Native.DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(Native.RECT))) != 0 && !Native.GetWindowRect(hwnd, out rect)) return null;
        if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) return null;
        return Rect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top);
    }
    static double Scale(IntPtr hwnd) { try { uint dpi = Native.GetDpiForWindow(hwnd); return dpi > 0 ? dpi / 96.0 : 1; } catch { return 1; } }
    static int ForegroundPid() { var hwnd = Native.GetForegroundWindow(); return hwnd == IntPtr.Zero ? 0 : WindowPid(hwnd); }
    static string Handle(IntPtr hwnd) { return hwnd.ToInt64().ToString(); }
    static Dictionary<string, object> TargetObject(int pid) {
        var result = new Dictionary<string, object> { { "pid", pid }, { "bundleID", BundleID(pid) }, { "appName", AppName(pid) } };
        var window = FocusWindow(pid);
        if (window != IntPtr.Zero) { result["windowID"] = Handle(window); result["windowName"] = WindowTitle(window); }
        return result;
    }
    static int Live(Dictionary<string, object> target) {
        int pid = Int(target, "pid", 0);
        string bundle = Str(target, "bundleID");
        if (pid <= 0 || !Alive(pid) || BundleID(pid) != bundle) return 0;
        return pid;
    }
    const string NeedsFront = "This action needs the app in front and another app is in front; no input was sent. Observe, press and setValue work while the app is in the background; ask the user to bring the app forward for this one";
    static int Running(Dictionary<string, object> target, bool foreground) {
        if (cancelled) Fail("Native operation cancelled; effects may be partial");
        int pid = Live(target);
        if (pid == 0) Fail("Computer target changed or exited; start a new session");
        if (foreground && ForegroundPid() != pid) Fail(NeedsFront);
        return pid;
    }
    const string WindowChanged = "Selected window changed: another window of the app has focus. In computer_code call tools.windows({}) then tools.selectWindow({windowID}) and observe, or start a new session";
    /** The session's window, or zero when no window of the app is open (the app scope). */
    static IntPtr Selected(Dictionary<string, object> target, out int pid) {
        pid = Running(target, false);
        var focused = FocusWindow(pid);
        var wanted = Str(target, "windowID");
        if (focused == IntPtr.Zero) return IntPtr.Zero;
        if (wanted != null && wanted != Handle(focused)) {
            long value;
            if (!long.TryParse(wanted, out value)) Fail(WindowChanged);
            if (AppWindows(pid).Contains(new IntPtr(value))) Fail(WindowChanged);
        }
        return focused;
    }

    // ------------------------------------------------------------ observation

    static readonly Dictionary<string, Reference> references = new Dictionary<string, Reference>();
    static readonly Dictionary<int, Dictionary<string, string>> stableIDs = new Dictionary<int, Dictionary<string, string>>();
    static long nodeCounter = new Random().Next(100, 899) * 1000L;
    static string NextID() { nodeCounter++; return "0." + nodeCounter; }
    static readonly Dictionary<string, string> Roles = new Dictionary<string, string> {
        { "Button", "AXButton" }, { "SplitButton", "AXButton" }, { "CheckBox", "AXCheckBox" }, { "RadioButton", "AXRadioButton" }, { "MenuItem", "AXMenuItem" },
        { "Menu", "AXMenu" }, { "MenuBar", "AXMenuBar" }, { "Edit", "AXTextField" }, { "Document", "AXTextArea" }, { "Text", "AXStaticText" },
        { "Hyperlink", "AXLink" }, { "ComboBox", "AXComboBox" }, { "List", "AXList" }, { "ListItem", "AXRow" }, { "DataGrid", "AXTable" }, { "Table", "AXTable" },
        { "DataItem", "AXRow" }, { "Tree", "AXOutline" }, { "TreeItem", "AXRow" }, { "Tab", "AXTabGroup" }, { "TabItem", "AXRadioButton" },
        { "ScrollBar", "AXScrollBar" }, { "Slider", "AXSlider" }, { "Spinner", "AXIncrementor" }, { "Image", "AXImage" }, { "Pane", "AXGroup" },
        { "Group", "AXGroup" }, { "Custom", "AXGroup" }, { "ToolBar", "AXToolbar" }, { "StatusBar", "AXGroup" }, { "TitleBar", "AXGroup" },
        { "Window", "AXWindow" }, { "Header", "AXGroup" }, { "HeaderItem", "AXButton" }, { "ProgressBar", "AXProgressIndicator" },
        { "Separator", "AXSplitter" }, { "Thumb", "AXValueIndicator" }, { "ToolTip", "AXHelpTag" }, { "Calendar", "AXGroup" }, { "SemanticZoom", "AXGroup" }, { "AppBar", "AXToolbar" },
    };
    static readonly string[] Textual = { "AXTextField", "AXTextArea", "AXComboBox" };
    static readonly string[] PointerOnly = { "AXTextField", "AXTextArea", "AXComboBox", "AXSecureTextField", "AXSlider", "AXIncrementor", "AXScrollBar", "AXValueIndicator" };
    static string Role(AutomationElement element, bool cached) {
        var info = cached ? element.Cached : element.Current;
        if (info.IsPassword) return "AXSecureTextField";
        var name = info.ControlType.ProgrammaticName.Replace("ControlType.", "");
        string role;
        return Roles.TryGetValue(name, out role) ? role : "AX" + name;
    }
    static bool Has(AutomationElement element, AutomationProperty property, bool cached) {
        try { return (bool)(cached ? element.GetCachedPropertyValue(property) : element.GetCurrentPropertyValue(property)); } catch { return false; }
    }
    static bool Pressable(AutomationElement element, bool cached) {
        return Has(element, AutomationElement.IsInvokePatternAvailableProperty, cached) || Has(element, AutomationElement.IsTogglePatternAvailableProperty, cached)
            || Has(element, AutomationElement.IsSelectionItemPatternAvailableProperty, cached) || Has(element, AutomationElement.IsExpandCollapsePatternAvailableProperty, cached);
    }
    static bool Writable(AutomationElement element, bool cached) {
        if (!Has(element, AutomationElement.IsValuePatternAvailableProperty, cached)) return false;
        try { return !(bool)(cached ? element.GetCachedPropertyValue(ValuePattern.IsReadOnlyProperty) : element.GetCurrentPropertyValue(ValuePattern.IsReadOnlyProperty)); } catch { return false; }
    }
    static string ValueText(AutomationElement element, bool cached) {
        try {
            if (Has(element, AutomationElement.IsValuePatternAvailableProperty, cached)) {
                var value = (cached ? element.GetCachedPropertyValue(ValuePattern.ValueProperty) : element.GetCurrentPropertyValue(ValuePattern.ValueProperty)) as string;
                if (!string.IsNullOrEmpty(value)) return value;
            }
            if (Has(element, AutomationElement.IsTextPatternAvailableProperty, cached)) {
                var pattern = (TextPattern)element.GetCurrentPattern(TextPattern.Pattern);
                return pattern.DocumentRange.GetText(300);
            }
        } catch { }
        return "";
    }
    static string Key(AutomationElement element) { try { return string.Join(".", element.GetRuntimeId()); } catch { return Guid.NewGuid().ToString(); } }
    static string Signature(AutomationElement element, bool withValue) {
        var info = element.Current;
        var text = Role(element, false) + "\0" + Clipped(info.Name);
        return withValue ? text + "\0" + Clipped(ValueText(element, false)) : text;
    }
    static Dictionary<string, object> ElementBounds(AutomationElement element, bool cached) {
        try {
            var info = cached ? element.Cached : element.Current;
            var rect = info.BoundingRectangle;
            if (rect.IsEmpty || rect.Width <= 0 || rect.Height <= 0 || info.IsOffscreen || double.IsInfinity(rect.X)) return null;
            return Rect(rect.X, rect.Y, rect.Width, rect.Height);
        } catch { return null; }
    }
    static CacheRequest NodeCache() {
        var request = new CacheRequest();
        foreach (var property in new AutomationProperty[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty,
            AutomationElement.BoundingRectangleProperty, AutomationElement.IsPasswordProperty, AutomationElement.IsOffscreenProperty, AutomationElement.IsInvokePatternAvailableProperty,
            AutomationElement.IsTogglePatternAvailableProperty, AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty,
            AutomationElement.IsValuePatternAvailableProperty, AutomationElement.IsTextPatternAvailableProperty, AutomationElement.IsKeyboardFocusableProperty, ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty })
            request.Add(property);
        request.TreeFilter = Automation.ControlViewCondition;
        return request;
    }
    static Dictionary<string, object> WindowNode(IntPtr hwnd, string id, int depth, bool appScope) {
        var node = new Dictionary<string, object> { { "id", id }, { "role", "AXWindow" }, { "name", WindowTitle(hwnd) }, { "states", new List<object> { "enabled" } }, { "actions", new List<object>() }, { "depth", depth } };
        var bounds = Bounds(hwnd);
        if (bounds != null) node["bounds"] = bounds;
        if (appScope && Native.IsIconic(hwnd)) ((List<object>)node["states"]).Add("minimized");
        return node;
    }
    static Dictionary<string, object> Observe(Dictionary<string, object> target) {
        int pid;
        var hwnd = Selected(target, out pid);
        references.Clear();
        if (hwnd == IntPtr.Zero) {
            var nodes = new List<object> { new Dictionary<string, object> { { "id", "0" }, { "role", "AXApplication" }, { "name", AppName(pid) }, { "states", new List<object> { "enabled" } }, { "actions", new List<object> { "key" } }, { "depth", 0 } } };
            foreach (var window in AppWindows(pid)) {
                var id = NextID();
                nodes.Add(WindowNode(window, id, 1, true));
                references[id] = new Reference { Window = window, Pid = pid, IsWindow = true, Signature = "", Stable = "" };
            }
            return new Dictionary<string, object> { { "nodes", nodes }, { "truncated", false }, { "scope", "app" } };
        }
        var request = NodeCache();
        AutomationElement root;
        try { root = AutomationElement.FromHandle(hwnd).GetUpdatedCache(request); } catch { Fail("The window offers no UI Automation tree"); return null; }
        var known = stableIDs.ContainsKey(pid) ? stableIDs[pid] : new Dictionary<string, string>();
        var seen = new Dictionary<string, string>();
        var result = new List<object>();
        int bytes = 0;
        bool truncated = false;
        var deadline = DateTime.UtcNow.AddSeconds(2);
        var walker = new TreeWalker(Automation.ControlViewCondition);
        Action<AutomationElement, int, bool> visit = null;
        visit = (element, depth, secureAbove) => {
            if (result.Count >= 500 || depth > 32 || bytes >= 58000 || DateTime.UtcNow > deadline || cancelled) { truncated = true; return; }
            string role;
            try { role = depth == 0 ? "AXWindow" : Role(element, true); } catch { return; }
            var info = element.Cached;
            bool secure = secureAbove || role == "AXSecureTextField";
            bool enabled = info.IsEnabled;
            string key = Key(element), id;
            if (depth == 0) id = "0"; else if (!known.TryGetValue(key, out id)) id = NextID();
            seen[key] = id;
            var bounds = depth == 0 ? (Bounds(hwnd) ?? ElementBounds(element, true)) : ElementBounds(element, true);
            var actions = new List<object>();
            bool textual = Textual.Contains(role);
            if (enabled && !secure) {
                if (Pressable(element, true)) actions.Add("press");
                if (textual && Writable(element, true)) actions.Add("setValue");
                if (bounds != null) { actions.Add("click"); actions.Add("key"); actions.Add("scroll"); actions.Add("drag"); if (textual) actions.Add("typeText"); }
            }
            var states = new List<object>();
            if (enabled) states.Add("enabled");
            if (info.HasKeyboardFocus) states.Add("focused");
            var node = new Dictionary<string, object> { { "id", id }, { "role", role }, { "name", secure ? "" : Clipped(info.Name) }, { "states", states }, { "actions", actions }, { "depth", depth } };
            var value = secure || !(textual || role == "AXSlider" || role == "AXIncrementor" || role == "AXProgressIndicator") ? "" : ValueText(element, true);
            if (secure) { node["secure"] = true; node["states"] = new List<object> { "secure" }; }
            else if (value.Length > 0) node["value"] = Clipped(value);
            if (bounds != null) node["bounds"] = bounds;
            int length = Json.Serialize(node).Length;
            if (bytes + length > 58000) { truncated = true; return; }
            bytes += length;
            result.Add(node);
            if (secure) return;
            references[id] = new Reference { Element = element, Signature = Signature(element, true), Stable = Signature(element, false), Window = hwnd, Pid = pid, Root = depth == 0 };
            AutomationElement child = null;
            try { child = walker.GetFirstChild(element, request); } catch { }
            while (child != null) {
                if (result.Count >= 500 || bytes >= 58000) { truncated = true; break; }
                visit(child, depth + 1, secure);
                try { child = walker.GetNextSibling(child, request); } catch { child = null; }
            }
        };
        visit(root, 0, false);
        stableIDs[pid] = seen;
        var observed = new Dictionary<string, object> { { "nodes", result }, { "truncated", truncated } };
        observed["scale"] = Scale(hwnd);
        return observed;
    }

    // ------------------------------------------------------------ input

    static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort> {
        { "tab", 0x09 }, { "escape", 0x1B }, { "enter", 0x0D }, { "space", 0x20 }, { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 },
        { "backspace", 0x08 }, { "delete", 0x2E }, { "home", 0x24 }, { "end", 0x23 }, { "pageUp", 0x21 }, { "pageDown", 0x22 },
    };
    static readonly ushort[] Extended = { 0x25, 0x26, 0x27, 0x28, 0x2E, 0x24, 0x23, 0x21, 0x22 };
    static readonly Dictionary<string, ushort> Modifiers = new Dictionary<string, ushort> { { "shift", 0x10 }, { "control", 0x11 }, { "command", 0x11 }, { "option", 0x12 } };
    static readonly List<Native.INPUT> held = new List<Native.INPUT>();
    static Native.INPUT KeyInput(ushort vk, ushort scan, uint flags) {
        var input = new Native.INPUT { type = 1 };
        input.u.ki = new Native.KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags };
        return input;
    }
    static Native.INPUT MouseInput(uint flags, uint data) {
        var input = new Native.INPUT { type = 0 };
        input.u.mi = new Native.MOUSEINPUT { dwFlags = flags, mouseData = data };
        return input;
    }
    static void Send(Native.INPUT input) {
        Effect();
        if (Native.SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Native.INPUT))) != 1) Fail("Windows refused the input (another app may be elevated or the desktop is locked); the result may be partial");
    }
    /** Something pressed is let go whatever happens next. */
    static void Hold(Native.INPUT down, Native.INPUT up) { Send(down); held.Add(up); }
    static void ReleaseAll() {
        for (int i = held.Count - 1; i >= 0; i--) { try { Native.SendInput(1, new[] { held[i] }, Marshal.SizeOf(typeof(Native.INPUT))); } catch { } }
        held.Clear();
    }
    static void Tap(ushort vk, IEnumerable<string> modifiers) {
        try {
            foreach (var name in modifiers) { ushort code; if (Modifiers.TryGetValue(name, out code)) Hold(KeyInput(code, 0, 0), KeyInput(code, 0, 2)); }
            uint extended = Extended.Contains(vk) ? 1u : 0u;
            Hold(KeyInput(vk, 0, extended), KeyInput(vk, 0, extended | 2));
        } finally { ReleaseAll(); }
    }
    const string SecureFocus = "A secure or unknown field has the keyboard focus, so no key was sent to it; what was typed before may be partial";
    /** What real keys reach right now: the approved app in front, with a focused element that is known and is not a password. */
    static AutomationElement Recipient(Dictionary<string, object> target) {
        Running(target, true);
        try {
            var focused = AutomationElement.FocusedElement;
            if (focused != null && !focused.Current.IsPassword) return focused;
        } catch (Exception error) { if (error is Failure) throw; }
        Fail(SecureFocus);
        return null;
    }
    static void TypeText(string value, Dictionary<string, object> target) {
        int pid = Int(target, "pid", 0), since = 0;
        foreach (char unit in value) {
            if (cancelled) Fail("Typing was cancelled; the result may be partial");
            // Real keys go to whatever is in front: the user may have switched apps since the last one.
            if (ForegroundPid() != pid) Fail("Another app came to the front while typing; no more was sent and the result is partial");
            if (since++ >= 16) { Recipient(target); since = 0; }
            // Enter may move the focus to another field.
            if (unit == '\n') { Tap(0x0D, new string[0]); since = 16; continue; }
            if (unit == '\r') continue;
            try { Hold(KeyInput(0, unit, 4), KeyInput(0, unit, 4 | 2)); } finally { ReleaseAll(); }
        }
    }
    /** The window that would take the click is the app's: one of another app may lie over it, also while the app has the focus. */
    static void OwnPoint(double[] at, int pid) {
        var point = new Native.POINT { X = (int)Math.Round(at[0]), Y = (int)Math.Round(at[1]) };
        var hwnd = Native.WindowFromPoint(point);
        if (hwnd != IntPtr.Zero && (WindowPid(hwnd) == pid || WindowPid(Native.GetAncestor(hwnd, 2)) == pid)) return;
        Fail("Another app's window covers this point, so no pointer input was sent to it; move that window away and observe again");
    }
    static void PointerTo(double x, double y) { Effect(); Native.SetCursorPos((int)Math.Round(x), (int)Math.Round(y)); }

    // ------------------------------------------------------------ indicator and input lease

    static Mutex lease;
    static Badge badge;
    static bool badgeVisible, program;
    static void AcquireLease() {
        if (lease != null) return;
        var mutex = new Mutex(false, "Local\\MendCodeComputerInput");
        bool owned;
        try { owned = mutex.WaitOne(0); } catch (AbandonedMutexException) { owned = true; }
        if (!owned) { mutex.Dispose(); Fail("Another MendCode process owns computer input"); }
        lease = mutex;
    }
    static void ReleaseLease() { if (lease != null) { try { lease.ReleaseMutex(); } catch { } lease.Dispose(); lease = null; } }
    static void ShowBadge(bool show) {
        if (show && badgeVisible) { AcquireLease(); return; }
        if (!show && program) return;
        if (!show) {
            if (badge != null && badgeVisible) badge.Invoke((Forms.MethodInvoker)delegate { badge.Hide(); });
            badgeVisible = false;
            ReleaseLease();
            return;
        }
        AcquireLease();
        if (badge == null) {
            var ready = new ManualResetEvent(false);
            var thread = new Thread(() => { badge = new Badge(); var unused = badge.Handle; ready.Set(); Forms.Application.Run(); });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
            if (!ready.WaitOne(5000)) Fail("Native control indicator did not start");
        }
        badge.Invoke((Forms.MethodInvoker)delegate {
            Native.ShowWindow(badge.Handle, 4);
            Native.SetWindowPos(badge.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0040);
            badge.Visible = true;
        });
        badgeVisible = true;
    }

    // ------------------------------------------------------------ actions

    static bool Descendant(AutomationElement element, AutomationElement ancestor) {
        var walker = TreeWalker.ControlViewWalker;
        var current = element;
        for (int i = 0; i < 80 && current != null; i++) {
            if (Automation.Compare(current, ancestor)) return true;
            try { current = walker.GetParent(current); } catch { return false; }
        }
        return false;
    }
    static void Validate(Reference reference, Dictionary<string, object> target, bool stable) {
        int pid;
        var window = Selected(target, out pid);
        if (reference.Pid != pid || (!reference.IsWindow && reference.Window != window)) Fail("Semantic node changed, is secure, or is stale; observe again");
        if (reference.Element == null) return;
        try {
            var root = AutomationElement.FromHandle(window);
            if (!Descendant(reference.Element, root) || reference.Element.Current.IsPassword || (!reference.Element.Current.IsEnabled && !reference.Root)) Fail("Semantic node changed, is secure, or is stale; observe again");
            if (Signature(reference.Element, !stable) != (stable ? reference.Stable : reference.Signature)) Fail("Semantic node changed, is secure, or is stale; observe again");
        } catch (ElementNotAvailableException) { Fail("Semantic node changed, is secure, or is stale; observe again"); }
    }
    static Reference Lookup(string id, Dictionary<string, object> target) {
        Reference reference;
        if (!references.TryGetValue(id, out reference)) Fail("Semantic node is stale; observe again");
        Validate(reference, target, false);
        return reference;
    }
    static double[] Center(Reference reference) {
        var bounds = reference.Element == null ? Bounds(reference.Window) : reference.Root ? (Bounds(reference.Window) ?? ElementBounds(reference.Element, false)) : ElementBounds(reference.Element, false);
        if (bounds == null) Fail("Node has no screen bounds, or it is scrolled out of view; scroll the area that holds it, observe again, then act");
        return new[] { (double)bounds["x"] + (double)bounds["width"] / 2, (double)bounds["y"] + (double)bounds["height"] / 2 };
    }
    /** A pattern call that opens a modal window can block until it closes: it runs aside and counts as sent after a moment. */
    static void Aside(Action call) {
        Exception error = null;
        var thread = new Thread(() => { try { call(); } catch (Exception failure) { error = failure; } });
        thread.IsBackground = true;
        Effect();
        thread.Start();
        if (thread.Join(1500) && error != null) Fail("The element's action failed; inspect the target before retrying");
    }
    static void Press(AutomationElement element) {
        object pattern;
        if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) { var invoke = (InvokePattern)pattern; Aside(() => invoke.Invoke()); return; }
        if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) { var toggle = (TogglePattern)pattern; Aside(() => toggle.Toggle()); return; }
        if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) { var item = (SelectionItemPattern)pattern; Aside(() => item.Select()); return; }
        if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
            var expand = (ExpandCollapsePattern)pattern;
            Aside(() => { if (expand.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) expand.Expand(); else expand.Collapse(); });
            return;
        }
        Fail("The node offers no press action; nothing was sent");
    }
    static void Perform(Step step, Dictionary<string, object> target) {
        var reference = step.Ref;
        var input = step.Input;
        var name = step.Name;
        lastRung = name == "press" || name == "setValue" ? "accessibility" : "system_input";
        Validate(reference, target, step.Stable);
        var element = reference.Element;
        try {
            if (name == "press") {
                if (element == null) Fail("The node offers no press action; nothing was sent");
                Press(element);
                return;
            }
            if (name == "setValue") {
                var value = Str(input, "value");
                object pattern;
                if (element == null || value == null || !Textual.Contains(Role(element, false)) || !element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) { Fail("Not a writable text node"); return; }
                Effect();
                ((ValuePattern)pattern).SetValue(value);
                var deadline = DateTime.UtcNow.AddSeconds(1);
                while (ValueText(element, false) != value && DateTime.UtcNow < deadline) Thread.Sleep(50);
                if (ValueText(element, false) != value) Fail("The value was accepted but not confirmed; observe before retrying");
                return;
            }
            bool plain = name == "click" && Str(input, "button") != "right" && Int(input, "count", 1) == 1;
            if (plain && element != null && Pressable(element, false) && !PointerOnly.Contains(Role(element, false))) {
                // A plain click on something that can be pressed is pressed: nothing moves and the app may stay behind others.
                lastRung = "accessibility";
                Press(element);
                return;
            }
            if (name == "scroll" && element != null) {
                var direction = Str(input, "direction") ?? "down";
                int steps = Math.Max(1, Math.Min(1000, Int(input, "amount", 300)) / 100);
                var walker = TreeWalker.ControlViewWalker;
                for (var current = element; current != null; current = walker.GetParent(current)) {
                    object pattern;
                    if (!current.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern)) continue;
                    var scroll = (ScrollPattern)pattern;
                    bool vertical = direction == "up" || direction == "down";
                    if (vertical ? !scroll.Current.VerticallyScrollable : !scroll.Current.HorizontallyScrollable) continue;
                    // Scrolled through the area's own pattern: the pointer stays where it is and the app may stay behind others.
                    lastRung = "accessibility";
                    Effect();
                    var amount = direction == "down" || direction == "right" ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement;
                    for (int i = 0; i < steps; i++) { if (vertical) scroll.ScrollVertical(amount); else scroll.ScrollHorizontal(amount); }
                    return;
                }
            }
            Running(target, true);
            if (name == "key" || name == "typeText") {
                // Only when it is not focused yet: focusing a text field again can select all of its text.
                if (element != null && element.Current.IsKeyboardFocusable && !element.Current.HasKeyboardFocus) { try { element.SetFocus(); } catch { } }
                Thread.Sleep(30);
                var recipient = Recipient(target);
                if (name == "key") {
                    var key = Str(input, "key") ?? "";
                    ushort vk;
                    if (!Keys.TryGetValue(key, out vk)) { if (key.Length == 1 && char.IsLetter(key[0])) vk = (ushort)char.ToUpperInvariant(key[0]); else { Fail("Unsupported key"); return; } }
                    var modifiers = new List<string>();
                    object raw;
                    if (input.TryGetValue("modifiers", out raw) && raw is object[]) foreach (var item in (object[])raw) modifiers.Add(item as string ?? "");
                    if (input.TryGetValue("modifiers", out raw) && raw is System.Collections.ArrayList) foreach (var item in (System.Collections.ArrayList)raw) modifiers.Add(item as string ?? "");
                    Tap(vk, modifiers);
                } else {
                    var value = Str(input, "value");
                    if (value == null || element == null || !Textual.Contains(Role(element, false))) Fail("Not a text input");
                    if (!Descendant(recipient, element)) Fail("Cannot focus this field for keyboard input; nothing was sent");
                    TypeText(value, target);
                }
                return;
            }
            var point = Center(reference);
            int owner = Int(target, "pid", 0);
            OwnPoint(point, owner);
            Native.POINT before;
            Native.GetCursorPos(out before);
            try {
                if (name == "scroll") {
                    var direction = Str(input, "direction") ?? "down";
                    int notches = Math.Max(1, Math.Min(1000, Int(input, "amount", 300)) / 100);
                    PointerTo(point[0], point[1]);
                    bool horizontal = direction == "left" || direction == "right";
                    int sign = direction == "up" || direction == "right" ? 1 : -1;
                    Send(MouseInput(horizontal ? 0x01000u : 0x0800u, unchecked((uint)(sign * 120 * notches))));
                    return;
                }
                if (name == "click") {
                    bool right = Str(input, "button") == "right";
                    PointerTo(point[0], point[1]);
                    for (int i = 0; i < Math.Min(2, Math.Max(1, Int(input, "count", 1))); i++) {
                        if (i > 0) OwnPoint(point, owner);
                        Hold(MouseInput(right ? 0x0008u : 0x0002u, 0), MouseInput(right ? 0x0010u : 0x0004u, 0));
                        ReleaseAll();
                    }
                    return;
                }
                if (name == "drag" && step.Destination != null) {
                    Validate(step.Destination, target, step.DestinationStable);
                    var end = Center(step.Destination);
                    OwnPoint(end, owner);
                    PointerTo(point[0], point[1]);
                    Hold(MouseInput(0x0002, 0), MouseInput(0x0004, 0));
                    for (int i = 1; i <= 18; i++) {
                        double t = i / 18.0, eased = t * t * (3 - 2 * t);
                        PointerTo(point[0] + (end[0] - point[0]) * eased, point[1] + (end[1] - point[1]) * eased);
                        Send(MouseInput(0x0001, 0));
                        Thread.Sleep(16);
                    }
                    ReleaseAll();
                    return;
                }
                Fail("Unsupported native action");
            } finally {
                ReleaseAll();
                // The user's own pointer goes back where it was.
                if (effectStarted) Native.SetCursorPos(before.X, before.Y);
            }
        } finally { ReleaseAll(); }
    }
    static Step Resolve(Dictionary<string, object> input, Dictionary<string, object> target) {
        var id = Str(input, "nodeID");
        var name = Str(input, "action");
        if (id == null || name == null) Fail("Invalid action");
        var step = new Step { Name = name, Node = id, Input = input, Ref = Lookup(id, target) };
        if (name == "drag") {
            var to = Str(input, "toNodeID");
            if (to == null) Fail("Drag requires a destination node");
            step.Destination = Lookup(to, target);
        }
        return step;
    }
    static void RequireControl() { if (!badgeVisible || lease == null) Fail("Visible control indicator or input lease is missing"); }
    static object ActionOne(Dictionary<string, object> target, Dictionary<string, object> input) {
        RequireControl();
        var step = Resolve(input, target);
        references.Clear();
        Perform(step, target);
        return new Dictionary<string, object> { { "dispatched", true }, { "method", lastRung } };
    }
    static object Batch(Dictionary<string, object> target, object[] steps) {
        RequireControl();
        if (steps.Length < 1 || steps.Length > 16) Fail("A batch holds 1 to 16 steps");
        var resolved = steps.Select(s => Resolve(s as Dictionary<string, object>, target)).ToList();
        references.Clear();
        var results = new List<object>();
        var acted = new HashSet<string>();
        bool posted = false;
        for (int index = 0; index < resolved.Count; index++) {
            var step = resolved[index];
            effectStarted = false;
            if (posted) Thread.Sleep(50);
            var destination = Str(step.Input, "toNodeID");
            step.Stable = acted.Contains(step.Node);
            step.DestinationStable = destination != null && acted.Contains(destination);
            try { Perform(step, target); } catch (Failure failure) {
                results.Add(new Dictionary<string, object> { { "index", index }, { "outcome", effectStarted ? "unknown" : "failed" }, { "error", failure.Message } });
                break;
            }
            results.Add(new Dictionary<string, object> { { "index", index }, { "outcome", "dispatched" }, { "method", lastRung } });
            acted.Add(step.Node);
            if (destination != null) acted.Add(destination);
            posted = step.Name != "press" && step.Name != "setValue";
        }
        effectStarted = false;
        return results;
    }

    // ------------------------------------------------------------ screenshots

    static object Capture(Dictionary<string, object> request) {
        var path = Str(request, "path");
        if (path == null) Fail("Missing capture path");
        int limit = Int(request, "max", 1280);
        var region = Map(request, "region");
        Bitmap shot;
        object windowValue;
        if (request.TryGetValue("windowID", out windowValue) && windowValue != null) {
            var hwnd = new IntPtr(Convert.ToInt64(windowValue));
            if (!Native.IsWindow(hwnd) || !Native.IsWindowVisible(hwnd)) Fail("No on-screen window has the Windows window handle " + Convert.ToInt64(windowValue) + "; capture the screen with no arguments, or a region such as an observed window's bounds");
            Native.RECT rect;
            Native.GetWindowRect(hwnd, out rect);
            shot = new Bitmap(Math.Max(1, rect.Right - rect.Left), Math.Max(1, rect.Bottom - rect.Top), PixelFormat.Format32bppArgb);
            using (var graphics = Graphics.FromImage(shot)) {
                var hdc = graphics.GetHdc();
                bool printed = Native.PrintWindow(hwnd, hdc, 2);
                graphics.ReleaseHdc(hdc);
                if (!printed) graphics.CopyFromScreen(rect.Left, rect.Top, 0, 0, shot.Size, CopyPixelOperation.SourceCopy);
            }
        } else {
            int left = Native.GetSystemMetrics(76), top = Native.GetSystemMetrics(77), width = Native.GetSystemMetrics(78), height = Native.GetSystemMetrics(79);
            if (region != null) {
                int x = Math.Max(left, Int(region, "x", 0)), y = Math.Max(top, Int(region, "y", 0));
                int right = Math.Min(left + width, Int(region, "x", 0) + Int(region, "width", 1)), bottom = Math.Min(top + height, Int(region, "y", 0) + Int(region, "height", 1));
                if (right <= x || bottom <= y) Fail("The region is outside the screen");
                left = x; top = y; width = right - x; height = bottom - y;
            }
            shot = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            using (var graphics = Graphics.FromImage(shot)) graphics.CopyFromScreen(left, top, 0, 0, shot.Size, CopyPixelOperation.SourceCopy);
        }
        using (shot) {
            double scale = Math.Min(1.0, (double)limit / Math.Max(shot.Width, shot.Height));
            int outWidth = Math.Max(1, (int)Math.Round(shot.Width * scale)), outHeight = Math.Max(1, (int)Math.Round(shot.Height * scale));
            using (var preview = new Bitmap(outWidth, outHeight, PixelFormat.Format24bppRgb)) {
                using (var graphics = Graphics.FromImage(preview)) {
                    graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    graphics.DrawImage(shot, 0, 0, outWidth, outHeight);
                }
                using (var file = new FileStream(path, FileMode.Truncate, FileAccess.Write)) preview.Save(file, ImageFormat.Png);
            }
            return new Dictionary<string, object> { { "width", outWidth }, { "height", outHeight }, { "resized", scale < 1 } };
        }
    }

    // ------------------------------------------------------------ apps and windows

    static object Apps() {
        var order = new List<int>();
        var counts = new Dictionary<int, int>();
        foreach (var hwnd in TopWindows()) {
            int pid = WindowPid(hwnd);
            if (!counts.ContainsKey(pid)) { counts[pid] = 0; order.Add(pid); }
            if (!Native.IsIconic(hwnd)) counts[pid]++;
        }
        int front = ForegroundPid(), own = Process.GetCurrentProcess().Id;
        var result = new List<object>();
        foreach (var pid in order.Take(128)) {
            if (pid == own) continue;
            var bundle = BundleID(pid);
            if (bundle.Length == 0) continue;
            var entry = new Dictionary<string, object> { { "pid", pid }, { "bundleID", bundle }, { "appName", AppName(pid) }, { "windows", counts[pid] } };
            if (pid == front) entry["active"] = true;
            result.Add(entry);
        }
        return result;
    }
    static object Windows(Dictionary<string, object> target) {
        int pid = Running(target, false);
        var focused = FocusWindow(pid);
        var result = new List<object>();
        foreach (var hwnd in AppWindows(pid).Take(64)) {
            var entry = new Dictionary<string, object> { { "id", Handle(hwnd) }, { "name", WindowTitle(hwnd) } };
            var bounds = Bounds(hwnd);
            if (bounds != null) { entry["bounds"] = bounds; entry["scale"] = Scale(hwnd); }
            if (Native.IsIconic(hwnd)) entry["minimized"] = true;
            if (hwnd == focused) entry["focused"] = true;
            result.Add(entry);
        }
        return result;
    }
    static object SelectWindow(Dictionary<string, object> target, Dictionary<string, object> request) {
        RequireControl();
        int pid = Running(target, false);
        IntPtr chosen = IntPtr.Zero;
        long value;
        var wanted = Str(request, "windowID");
        var node = Str(request, "nodeID");
        Reference reference;
        if (wanted != null && long.TryParse(wanted, out value)) chosen = new IntPtr(value);
        else if (node != null && references.TryGetValue(node, out reference) && reference.Pid == pid && (reference.IsWindow || reference.Root)) chosen = reference.Window;
        if (chosen == IntPtr.Zero || !AppWindows(pid).Contains(chosen)) Fail("Unknown window: give a windowID from tools.windows({}) or the nodeID of a window in the current observation");
        references.Clear();
        Effect();
        bool restored = Native.IsIconic(chosen);
        // Restored without taking the focus from the user's window; it is brought forward only while the app is in front.
        if (restored) Native.ShowWindow(chosen, 4);
        if (ForegroundPid() == pid) Native.SetForegroundWindow(chosen);
        var deadline = DateTime.UtcNow.AddSeconds(1);
        while (FocusWindow(pid) != chosen && DateTime.UtcNow < deadline) Thread.Sleep(50);
        var result = TargetObject(pid);
        bool confirmed = Str(result, "windowID") == Handle(chosen);
        if (!confirmed) { result["windowID"] = Handle(chosen); result["windowName"] = WindowTitle(chosen); }
        return new Dictionary<string, object> { { "target", result }, { "focused", confirmed }, { "restored", restored }, { "minimized", Native.IsIconic(chosen) } };
    }
    static string Installed(string bundle) {
        foreach (var hive in new[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine }) {
            try {
                using (var key = hive.OpenSubKey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + bundle)) {
                    var path = key == null ? null : key.GetValue("") as string;
                    if (!string.IsNullOrEmpty(path) && File.Exists(path.Trim('"'))) return path.Trim('"');
                }
            } catch { }
        }
        var dirs = new List<string> { Environment.SystemDirectory, Environment.GetFolderPath(Environment.SpecialFolder.Windows) };
        dirs.AddRange((Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'));
        foreach (var dir in dirs) {
            if (string.IsNullOrEmpty(dir) || bundle.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) continue;
            try { var path = Path.Combine(dir.Trim(), bundle); if (File.Exists(path)) return path; } catch { }
        }
        return null;
    }
    static object ResolveApp(string bundle) {
        foreach (var hwnd in TopWindows()) {
            int pid = WindowPid(hwnd);
            if (BundleID(pid) == bundle) return new Dictionary<string, object> { { "pid", pid }, { "bundleID", bundle }, { "appName", AppName(pid) } };
        }
        var path = Installed(bundle);
        if (path == null) Fail("Application is not installed");
        string name = Path.GetFileNameWithoutExtension(path);
        try { var info = FileVersionInfo.GetVersionInfo(path); if (!string.IsNullOrEmpty(info.FileDescription)) name = info.FileDescription; } catch { }
        return new Dictionary<string, object> { { "pid", 0 }, { "bundleID", bundle }, { "appName", Clipped(name) } };
    }
    static object Activate(Dictionary<string, object> target) {
        var bundle = Str(target, "bundleID");
        if (bundle == null) Fail("Missing bundle ID");
        // A running app is only identified: nothing of it changes, so an observe-only session needs no indicator.
        if (Int(target, "pid", 0) > 0) return TargetObject(Running(target, false));
        RequireControl();
        var path = Installed(bundle);
        if (path == null) Fail("Application is not installed");
        var before = new HashSet<IntPtr>(TopWindows());
        // Opened without being activated where the app allows it (SW_SHOWNOACTIVATE).
        var startup = new Native.STARTUPINFO { cb = Marshal.SizeOf(typeof(Native.STARTUPINFO)), dwFlags = 1, wShowWindow = 4 };
        Native.PROCESS_INFORMATION info;
        Effect();
        if (!Native.CreateProcess(path, new StringBuilder("\"" + path + "\""), IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref startup, out info)) Fail("Application launch failed; it may have opened. Inspect before retrying.");
        Native.CloseHandle(info.hProcess);
        Native.CloseHandle(info.hThread);
        var deadline = DateTime.UtcNow.AddSeconds(8);
        while (DateTime.UtcNow < deadline) {
            foreach (var hwnd in TopWindows()) {
                if (before.Contains(hwnd)) continue;
                int pid = WindowPid(hwnd);
                if (BundleID(pid) == bundle) { Thread.Sleep(200); return TargetObject(pid); }
            }
            Thread.Sleep(100);
        }
        Fail("Application launch failed or timed out; it may have opened. Inspect before retrying.");
        return null;
    }
    static object Navigation(Dictionary<string, object> request) {
        int pid = Int(request, "pid", 0);
        if (pid == 0 || ForegroundPid() != pid) Fail("Foreground application changed; capture again");
        ushort vk;
        if (!Keys.TryGetValue(Str(request, "key") ?? "", out vk)) Fail("Unsupported key");
        try {
            var focused = AutomationElement.FocusedElement;
            if (focused != null && (focused.Current.IsPassword || focused.Current.ProcessId != pid)) Fail("Cannot send a key to a secure or unknown focused element");
        } catch (ElementNotAvailableException) { }
        RequireControl();
        Tap(vk, new string[0]);
        return new Dictionary<string, object> { { "method", "system_input" } };
    }

    static object Dispatch(Dictionary<string, object> request) {
        var name = Str(request, "method");
        var target = Map(request, "target") ?? new Dictionary<string, object>();
        switch (name) {
            case "ping": return new Dictionary<string, object> { { "pid", Process.GetCurrentProcess().Id }, { "trusted", true } };
            case "foreground": {
                int pid = ForegroundPid();
                if (pid == 0) Fail("No identifiable foreground app");
                return TargetObject(pid);
            }
            case "apps": return Apps();
            case "resolve": {
                var bundle = Str(request, "bundleID");
                if (bundle == null) Fail("Missing bundle ID");
                return ResolveApp(bundle.ToLowerInvariant());
            }
            case "activate": return Activate(target);
            case "windows": return Windows(target);
            case "selectWindow": return SelectWindow(target, request);
            case "reopen": Fail("Asking an app to reopen its window is available on macOS only; nothing was sent. Start the app again with its bundleID, or press a menu item"); return null;
            case "identify": { int pid = Live(target); return pid == 0 ? null : TargetObject(pid); }
            case "observe": return Observe(target);
            case "batch": {
                object steps;
                request.TryGetValue("steps", out steps);
                var list = steps as object[] ?? (steps is System.Collections.ArrayList ? ((System.Collections.ArrayList)steps).ToArray() : new object[0]);
                return Batch(target, list);
            }
            case "action": return ActionOne(target, Map(request, "input") ?? new Dictionary<string, object>());
            case "navigation": return Navigation(request);
            case "program": {
                object active;
                if (request.TryGetValue("active", out active) && active is bool && (bool)active) {
                    if (program) Fail("Another native computer program is running");
                    Running(target, false);
                    ShowBadge(true);
                    program = true;
                } else { program = false; ReleaseLease(); }
                return new Dictionary<string, object> { { "active", program } };
            }
            case "indicator": {
                object visible;
                ShowBadge(request.TryGetValue("visible", out visible) && visible is bool && (bool)visible);
                return new Dictionary<string, object> { { "visible", badgeVisible } };
            }
            case "release": {
                ReleaseAll();
                references.Clear();
                stableIDs.Remove(Int(target, "pid", 0));
                if (!program) ShowBadge(false);
                return new Dictionary<string, object> { { "released", true } };
            }
            case "capture": return Capture(request);
        }
        Fail("Unknown native method");
        return null;
    }

    static int Main() {
        try { if (!Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) Native.SetProcessDPIAware(); } catch { try { Native.SetProcessDPIAware(); } catch { } }
        Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs args) { cancelled = true; args.Cancel = true; };
        var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        var output = Console.OpenStandardOutput();
        var encoding = new UTF8Encoding(false);
        string line;
        while (!cancelled && (line = reader.ReadLine()) != null) {
            Dictionary<string, object> reply;
            effectStarted = false;
            try {
                var request = line.Length > 0 && line.Length <= 131072 ? Json.DeserializeObject(line) as Dictionary<string, object> : null;
                if (request == null) Fail("Invalid bounded JSON request");
                reply = new Dictionary<string, object> { { "ok", true }, { "value", Dispatch(request) } };
            } catch (Failure failure) {
                reply = new Dictionary<string, object> { { "ok", false }, { "error", failure.Message }, { "delivery", effectStarted ? "unknown" : "not_delivered" } };
            } catch (Exception error) {
                var message = "Native computer operation failed: " + error.Message;
                reply = new Dictionary<string, object> { { "ok", false }, { "error", message.Length > 4000 ? message.Substring(0, 4000) : message }, { "delivery", effectStarted ? "unknown" : "not_delivered" } };
            }
            var bytes = encoding.GetBytes(Json.Serialize(reply) + "\n");
            output.Write(bytes, 0, bytes.Length);
            output.Flush();
        }
        ReleaseAll();
        program = false;
        try { ShowBadge(false); } catch { }
        return 0;
    }
}
