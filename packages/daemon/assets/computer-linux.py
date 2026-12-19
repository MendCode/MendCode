# MendCode Computer Use helper for Linux: the same private stdio protocol as the macOS helper (computer.swift).
# X11 through libX11/libXtst (ctypes): windows, screenshots, input. The accessibility tree through AT-SPI (python3-gi), when present.
# Under Wayland only AT-SPI reading is possible: listing apps, windows and observing work; input and screenshots are refused.
import ctypes, ctypes.util, fcntl, json, os, select, shutil, signal, struct, subprocess, sys, time, uuid, zlib
from ctypes import POINTER, byref, c_char_p, c_int, c_long, c_uint, c_ulong, c_void_p, Structure, Union, CFUNCTYPE

class Failure(Exception):
    def __init__(self, message, code=None):
        Exception.__init__(self, message)
        self.message, self.code = message, code

def fail(message, code=None):
    raise Failure(message, code)

cancelled = False
def on_term(_signum, _frame):
    global cancelled
    cancelled = True
signal.signal(signal.SIGTERM, on_term)
signal.signal(signal.SIGINT, on_term)
effect_started = False
last_rung = "accessibility"
def effect():
    global effect_started
    effect_started = True

def clipped(value):
    text = "" if value is None else str(value)
    return text[:256].replace("\n", " ").replace("\r", " ").replace("\t", " ")

WAYLAND = os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland" or (bool(os.environ.get("WAYLAND_DISPLAY")) and not os.environ.get("DISPLAY"))
NO_WAYLAND = "Controlling apps and screenshots are not supported on Wayland yet; listing apps and observing them works. Log in to an X11 session (\"on Xorg\") to control apps. No input was sent."

# ---------------------------------------------------------------- X11

Window = c_ulong
Atom = c_ulong
class XImage(Structure):
    _fields_ = [("width", c_int), ("height", c_int), ("xoffset", c_int), ("format", c_int), ("data", c_void_p), ("byte_order", c_int),
                ("bitmap_unit", c_int), ("bitmap_bit_order", c_int), ("bitmap_pad", c_int), ("depth", c_int), ("bytes_per_line", c_int),
                ("bits_per_pixel", c_int), ("red_mask", c_ulong), ("green_mask", c_ulong), ("blue_mask", c_ulong)]
class XClientMessageEvent(Structure):
    _fields_ = [("type", c_int), ("serial", c_ulong), ("send_event", c_int), ("display", c_void_p), ("window", Window), ("message_type", Atom), ("format", c_int), ("data", c_long * 5)]
class XEvent(Union):
    _fields_ = [("type", c_int), ("xclient", XClientMessageEvent), ("pad", c_long * 24)]
class XSetWindowAttributes(Structure):
    _fields_ = [("background_pixmap", c_ulong), ("background_pixel", c_ulong), ("border_pixmap", c_ulong), ("border_pixel", c_ulong), ("bit_gravity", c_int), ("win_gravity", c_int),
                ("backing_store", c_int), ("backing_planes", c_ulong), ("backing_pixel", c_ulong), ("save_under", c_int), ("event_mask", c_long), ("do_not_propagate_mask", c_long),
                ("override_redirect", c_int), ("colormap", c_ulong), ("cursor", c_ulong)]

def load(name, fallback):
    try:
        return ctypes.CDLL(ctypes.util.find_library(name) or fallback)
    except OSError:
        try:
            return ctypes.CDLL(fallback)
        except OSError:
            return None

x11 = None if WAYLAND or not os.environ.get("DISPLAY") else load("X11", "libX11.so.6")
xtst = load("Xtst", "libXtst.so.6") if x11 else None
xext = load("Xext", "libXext.so.6") if x11 else None
display = None
ERROR_HANDLER = CFUNCTYPE(c_int, c_void_p, c_void_p)(lambda _d, _e: 0)
if x11:
    x11.XOpenDisplay.restype = c_void_p
    x11.XOpenDisplay.argtypes = [c_char_p]
    x11.XDefaultRootWindow.restype = Window
    x11.XDefaultRootWindow.argtypes = [c_void_p]
    x11.XInternAtom.restype = Atom
    x11.XInternAtom.argtypes = [c_void_p, c_char_p, c_int]
    x11.XGetWindowProperty.argtypes = [c_void_p, Window, Atom, c_long, c_long, c_int, Atom, POINTER(Atom), POINTER(c_int), POINTER(c_ulong), POINTER(c_ulong), POINTER(c_void_p)]
    x11.XFree.argtypes = [c_void_p]
    x11.XGetGeometry.argtypes = [c_void_p, Window, POINTER(Window), POINTER(c_int), POINTER(c_int), POINTER(c_uint), POINTER(c_uint), POINTER(c_uint), POINTER(c_uint)]
    x11.XTranslateCoordinates.argtypes = [c_void_p, Window, Window, c_int, c_int, POINTER(c_int), POINTER(c_int), POINTER(Window)]
    x11.XGetImage.restype = POINTER(XImage)
    x11.XGetImage.argtypes = [c_void_p, Window, c_int, c_int, c_uint, c_uint, c_ulong, c_int]
    x11.XDestroyImage.argtypes = [POINTER(XImage)]
    x11.XQueryPointer.argtypes = [c_void_p, Window, POINTER(Window), POINTER(Window), POINTER(c_int), POINTER(c_int), POINTER(c_int), POINTER(c_int), POINTER(c_uint)]
    x11.XKeysymToKeycode.restype = ctypes.c_ubyte
    x11.XKeysymToKeycode.argtypes = [c_void_p, c_ulong]
    x11.XkbKeycodeToKeysym.restype = c_ulong
    x11.XkbKeycodeToKeysym.argtypes = [c_void_p, ctypes.c_ubyte, c_int, c_int]
    x11.XDisplayKeycodes.argtypes = [c_void_p, POINTER(c_int), POINTER(c_int)]
    x11.XGetKeyboardMapping.restype = POINTER(c_ulong)
    x11.XGetKeyboardMapping.argtypes = [c_void_p, ctypes.c_ubyte, c_int, POINTER(c_int)]
    x11.XChangeKeyboardMapping.argtypes = [c_void_p, c_int, c_int, POINTER(c_ulong), c_int]
    x11.XSendEvent.argtypes = [c_void_p, Window, c_int, c_long, POINTER(XEvent)]
    x11.XMapWindow.argtypes = [c_void_p, Window]
    x11.XMapRaised.argtypes = [c_void_p, Window]
    x11.XUnmapWindow.argtypes = [c_void_p, Window]
    x11.XRaiseWindow.argtypes = [c_void_p, Window]
    x11.XCreateSimpleWindow.restype = Window
    x11.XCreateSimpleWindow.argtypes = [c_void_p, Window, c_int, c_int, c_uint, c_uint, c_uint, c_ulong, c_ulong]
    x11.XChangeWindowAttributes.argtypes = [c_void_p, Window, c_ulong, POINTER(XSetWindowAttributes)]
    x11.XCreateGC.restype = c_void_p
    x11.XCreateGC.argtypes = [c_void_p, Window, c_ulong, c_void_p]
    x11.XSetForeground.argtypes = [c_void_p, c_void_p, c_ulong]
    x11.XDrawString.argtypes = [c_void_p, Window, c_void_p, c_int, c_int, c_char_p, c_int]
    x11.XFillRectangle.argtypes = [c_void_p, Window, c_void_p, c_int, c_int, c_uint, c_uint]
    x11.XFlush.argtypes = [c_void_p]
    x11.XSync.argtypes = [c_void_p, c_int]
    x11.XPending.argtypes = [c_void_p]
    x11.XNextEvent.argtypes = [c_void_p, POINTER(XEvent)]
    x11.XConnectionNumber.argtypes = [c_void_p]
    x11.XWidthOfScreen.argtypes = [c_void_p]
    x11.XDefaultScreenOfDisplay.restype = c_void_p
    x11.XDefaultScreenOfDisplay.argtypes = [c_void_p]
    x11.XSetErrorHandler(ERROR_HANDLER)
    display = x11.XOpenDisplay(None)
    if not display:
        x11 = None
if xtst:
    xtst.XTestFakeMotionEvent.argtypes = [c_void_p, c_int, c_int, c_int, c_ulong]
    xtst.XTestFakeButtonEvent.argtypes = [c_void_p, c_uint, c_int, c_ulong]
    xtst.XTestFakeKeyEvent.argtypes = [c_void_p, c_uint, c_int, c_ulong]
if xext:
    try:
        xext.XShapeCombineRectangles.argtypes = [c_void_p, Window, c_int, c_int, c_int, c_void_p, c_int, c_int, c_int]
    except AttributeError:
        xext = None

def root():
    return x11.XDefaultRootWindow(display)

atoms = {}
def atom(name):
    if name not in atoms:
        atoms[name] = x11.XInternAtom(display, name.encode(), 0)
    return atoms[name]

def prop(window, name, kind=0, length=4096):
    actual, fmt, count, after, data = Atom(), c_int(), c_ulong(), c_ulong(), c_void_p()
    if x11.XGetWindowProperty(display, window, atom(name), 0, length, 0, kind, byref(actual), byref(fmt), byref(count), byref(after), byref(data)) != 0 or not data.value:
        return None
    try:
        n = count.value
        if fmt.value == 32:
            return list(ctypes.cast(data, POINTER(c_ulong))[:n])
        if fmt.value == 8:
            return ctypes.string_at(data, n)
        return None
    finally:
        x11.XFree(data)

def window_pid(window):
    value = prop(window, "_NET_WM_PID")
    return int(value[0]) if value else 0

def window_name(window):
    raw = prop(window, "_NET_WM_NAME") or prop(window, "WM_NAME")
    return clipped(raw.decode("utf-8", "replace")) if isinstance(raw, bytes) else ""

def window_class(window):
    raw = prop(window, "WM_CLASS")
    parts = raw.split(b"\0") if isinstance(raw, bytes) else []
    return [part.decode("utf-8", "replace") for part in parts if part]

def window_hidden(window):
    return atom("_NET_WM_STATE_HIDDEN") in (prop(window, "_NET_WM_STATE") or [])

def client_windows(stacking=False):
    if not x11:
        return []
    return [int(w) for w in (prop(root(), "_NET_CLIENT_LIST_STACKING" if stacking else "_NET_CLIENT_LIST") or [])]

def normal_window(window):
    kinds = prop(window, "_NET_WM_WINDOW_TYPE") or []
    return not any(kind in kinds for kind in (atom("_NET_WM_WINDOW_TYPE_DOCK"), atom("_NET_WM_WINDOW_TYPE_DESKTOP")))

def geometry(window):
    r, x, y, w, h, border, depth, child = Window(), c_int(), c_int(), c_uint(), c_uint(), c_uint(), c_uint(), Window()
    if not x11.XGetGeometry(display, window, byref(r), byref(x), byref(y), byref(w), byref(h), byref(border), byref(depth)):
        return None
    rx, ry = c_int(), c_int()
    if not x11.XTranslateCoordinates(display, window, root(), 0, 0, byref(rx), byref(ry), byref(child)):
        return None
    return {"x": float(rx.value), "y": float(ry.value), "width": float(w.value), "height": float(h.value)}

def active_window():
    value = prop(root(), "_NET_ACTIVE_WINDOW") if x11 else None
    return int(value[0]) if value and value[0] else 0

def app_windows(pid):
    return [w for w in client_windows() if window_pid(w) == pid and normal_window(w)]

def app_focus_window(pid):
    """The window of the app that is highest in the stacking order and not minimized: its own focused window, as macOS keeps one per app."""
    for window in reversed(client_windows(stacking=True)):
        if window_pid(window) == pid and normal_window(window) and not window_hidden(window):
            return window
    return 0

def client_message(window, name, values):
    event = XEvent()
    event.xclient.type = 33
    event.xclient.send_event = 1
    event.xclient.display = display
    event.xclient.window = window
    event.xclient.message_type = atom(name)
    event.xclient.format = 32
    for index, value in enumerate(values[:5]):
        event.xclient.data[index] = value
    x11.XSendEvent(display, root(), 0, (1 << 20) | (1 << 19), byref(event))
    x11.XFlush(display)

# ---------------------------------------------------------------- processes and identities

INTERPRETERS = ("python", "node", "gjs", "java", "perl", "ruby", "sh", "bash", "mono", "electron")
def bundle_id(pid):
    """A stable name for an app on Linux: its executable's file name, or the script an interpreter runs."""
    try:
        exe = os.path.basename(os.readlink("/proc/%d/exe" % pid)).replace(" (deleted)", "")
    except OSError:
        exe = ""
    try:
        with open("/proc/%d/cmdline" % pid, "rb") as handle:
            argv = [part.decode("utf-8", "replace") for part in handle.read().split(b"\0") if part]
    except OSError:
        argv = []
    if not exe and argv:
        exe = os.path.basename(argv[0])
    if exe.startswith(INTERPRETERS):
        for arg in argv[1:]:
            if not arg.startswith("-"):
                return os.path.basename(arg) or exe
    return exe

def alive(pid):
    try:
        os.kill(pid, 0)
        return os.path.exists("/proc/%d" % pid)
    except OSError:
        return False

desktop_names = None
def desktop_index():
    global desktop_names
    if desktop_names is not None:
        return desktop_names
    desktop_names = {}
    dirs = [os.path.join(os.path.expanduser("~"), ".local/share")] + (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":")
    for base in dirs:
        folder = os.path.join(base, "applications")
        try:
            names = os.listdir(folder)
        except OSError:
            continue
        for file in names:
            if not file.endswith(".desktop"):
                continue
            name, execute, wm, hidden = "", "", "", False
            try:
                with open(os.path.join(folder, file), "r", encoding="utf-8", errors="replace") as handle:
                    section = ""
                    for line in handle:
                        line = line.strip()
                        if line.startswith("["):
                            section = line
                        elif section == "[Desktop Entry]":
                            if line.startswith("Name=") and not name: name = line[5:]
                            elif line.startswith("Exec="): execute = line[5:].split(" ")[0]
                            elif line.startswith("StartupWMClass="): wm = line[15:]
                            elif line in ("NoDisplay=true", "Hidden=true"): hidden = True
            except OSError:
                continue
            entry = {"name": name, "file": os.path.join(folder, file), "exec": execute, "hidden": hidden}
            for key in (file[:-8], os.path.basename(execute), wm.lower()):
                if key and key not in desktop_names:
                    desktop_names[key] = entry
    return desktop_names

def app_name(pid, bundle):
    entry = desktop_index().get(bundle)
    if entry and entry["name"]:
        return clipped(entry["name"])
    for window in app_windows(pid):
        names = window_class(window)
        if names:
            entry = desktop_index().get(names[0].lower()) or desktop_index().get(names[-1].lower())
            return clipped(entry["name"] if entry and entry["name"] else names[-1])
    app = atspi_app(pid)
    if app is not None:
        return clipped(safe(app.get_name, "") or bundle)
    return clipped(bundle)

# ---------------------------------------------------------------- AT-SPI

def a11y_bus():
    """Whether the accessibility bus answers: libatspi ends the whole process when it cannot reach it, so it is asked first."""
    if os.environ.get("AT_SPI_BUS_ADDRESS"):
        return True
    try:
        from gi.repository import Gio
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        bus.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress", None, None, Gio.DBusCallFlags.NONE, 3000, None)
        return True
    except Exception:
        return False

Atspi = None
try:
    import gi
    gi.require_version("Atspi", "2.0")
    if not a11y_bus():
        raise ImportError("no accessibility bus")
    from gi.repository import Atspi as _Atspi
    Atspi = _Atspi
    try:
        Atspi.init()
    except Exception:
        pass
    try:
        Atspi.set_timeout(1500, 3000)
    except Exception:
        pass
except Exception:
    Atspi = None

def safe(call, fallback, *args):
    try:
        value = call(*args)
        return fallback if value is None else value
    except Exception:
        return fallback

def atspi_apps():
    if Atspi is None:
        return []
    desktop = safe(Atspi.get_desktop, None, 0)
    if desktop is None:
        return []
    return [app for app in (safe(desktop.get_child_at_index, None, i) for i in range(safe(desktop.get_child_count, 0))) if app is not None]

def atspi_app(pid):
    for app in atspi_apps():
        if safe(app.get_process_id, 0) == pid:
            return app
    return None

def children(element):
    count = min(safe(element.get_child_count, 0), 1000)
    result = []
    for index in range(count):
        child = safe(element.get_child_at_index, None, index)
        if child is not None:
            result.append(child)
    return result

def states(element):
    state = safe(element.get_state_set, None)
    def has(name):
        kind = getattr(Atspi.StateType, name, None)
        return bool(state is not None and kind is not None and safe(state.contains, False, kind))
    return has

def interfaces(element):
    return set(safe(element.get_interfaces, []))

def extents(element):
    if "Component" not in interfaces(element):
        return None
    rect = safe(Atspi.Component.get_extents, None, element, Atspi.CoordType.SCREEN)
    if rect is None or rect.width <= 0 or rect.height <= 0 or rect.x < -100000 or rect.y < -100000:
        return None
    return {"x": float(rect.x), "y": float(rect.y), "width": float(rect.width), "height": float(rect.height)}

def frames(app):
    return [child for child in children(app) if safe(child.get_role_name, "") in ("frame", "window", "dialog", "alert", "file chooser")]

ROLES = {"push button": "AXButton", "toggle button": "AXCheckBox", "check box": "AXCheckBox", "radio button": "AXRadioButton", "menu item": "AXMenuItem",
         "check menu item": "AXMenuItem", "radio menu item": "AXMenuItem", "tearoff menu item": "AXMenuItem", "menu": "AXMenu", "menu bar": "AXMenuBar",
         "popup menu": "AXMenu", "text": "AXTextField", "entry": "AXTextField", "password text": "AXSecureTextField", "label": "AXStaticText", "static": "AXStaticText",
         "link": "AXLink", "combo box": "AXComboBox", "list": "AXList", "list box": "AXList", "list item": "AXRow", "table": "AXTable", "table cell": "AXCell",
         "table row": "AXRow", "tree": "AXOutline", "tree table": "AXOutline", "tree item": "AXRow", "page tab": "AXRadioButton", "page tab list": "AXTabGroup",
         "scroll bar": "AXScrollBar", "scroll pane": "AXScrollArea", "viewport": "AXScrollArea", "slider": "AXSlider", "spin button": "AXIncrementor", "image": "AXImage",
         "icon": "AXImage", "panel": "AXGroup", "filler": "AXGroup", "section": "AXGroup", "form": "AXGroup", "grouping": "AXGroup", "layered pane": "AXGroup",
         "split pane": "AXSplitGroup", "separator": "AXSplitter", "tool bar": "AXToolbar", "status bar": "AXGroup", "document web": "AXWebArea",
         "document frame": "AXWebArea", "heading": "AXHeading", "paragraph": "AXStaticText", "progress bar": "AXProgressIndicator", "frame": "AXWindow",
         "window": "AXWindow", "dialog": "AXWindow", "alert": "AXWindow", "file chooser": "AXWindow", "application": "AXApplication", "unknown": "AXUnknown"}
TEXTUAL = ("AXTextField", "AXTextArea", "AXComboBox")
PRESS = ("click", "press", "activate", "toggle", "jump", "open", "select")

def role_of(element, has=None):
    name = safe(element.get_role_name, "unknown")
    role = ROLES.get(name) or "AX" + "".join(part.capitalize() for part in name.split())
    if role == "AXTextField" and has is not None and has("MULTI_LINE"):
        role = "AXTextArea"
    if "password" in name:
        role = "AXSecureTextField"
    return role

def press_index(element):
    if "Action" not in interfaces(element):
        return -1
    count = safe(Atspi.Action.get_n_actions, 0, element)
    # get_name where the library has it (get_action_name is deprecated there), the older name elsewhere.
    named = getattr(Atspi.Action, "get_name", None) or Atspi.Action.get_action_name
    names = [safe(named, "", element, i).lower() for i in range(count)]
    for wanted in PRESS:
        if wanted in names:
            return names.index(wanted)
    return -1

def element_text(element):
    if "Text" in interfaces(element):
        count = safe(Atspi.Text.get_character_count, 0, element)
        return safe(Atspi.Text.get_text, "", element, 0, min(count, 300))
    if "Value" in interfaces(element):
        value = safe(Atspi.Value.get_current_value, None, element)
        return "" if value is None else ("%g" % value)
    return ""

def editable(element, has):
    return "EditableText" in interfaces(element) and has("EDITABLE")

def signature(element, value=True):
    has = states(element)
    parts = [role_of(element, has), clipped(safe(element.get_name, ""))]
    if value:
        parts.append(clipped(element_text(element)))
    return "\0".join(parts)

def descendant(element, ancestor):
    current = element
    for _ in range(80):
        if current is None:
            return False
        if current == ancestor:
            return True
        current = safe(current.get_parent, None)
    return False

# ---------------------------------------------------------------- windows, targets, sessions

window_handles = {}   # handle -> {"pid", "xid", "frame"}
def handle_for(pid, xid=0, frame=None):
    for key, entry in window_handles.items():
        if entry["pid"] == pid and ((xid and entry["xid"] == xid) or (frame is not None and entry["frame"] is not None and entry["frame"] == frame)):
            if frame is not None:
                entry["frame"] = frame
            return key
    key = str(xid) if xid else "a" + uuid.uuid4().hex[:12]
    if len(window_handles) >= 512:
        window_handles.pop(next(iter(window_handles)))
    window_handles[key] = {"pid": pid, "xid": xid, "frame": frame}
    return key

def frame_for(pid, xid):
    """The AT-SPI frame that shows an X window: same title first, then the nearest position and size."""
    app = atspi_app(pid)
    if app is None:
        return None
    candidates = frames(app)
    if not xid:
        return next((f for f in candidates if states(f)("ACTIVE")), None) or next((f for f in candidates if states(f)("SHOWING")), None)
    title, box = window_name(xid), geometry(xid)
    named = [f for f in candidates if clipped(safe(f.get_name, "")) == title]
    pool = named if named else candidates
    if not pool:
        return None
    if len(pool) == 1 or box is None:
        return pool[0]
    def distance(f):
        e = extents(f)
        if e is None:
            return 1e12
        return abs(e["x"] - box["x"]) + abs(e["y"] - box["y"]) + abs(e["width"] - box["width"]) + abs(e["height"] - box["height"])
    return min(pool, key=distance)

def focus_window(pid):
    """(handle, name) of the app's own focused window, or None: the app has no open window."""
    if x11:
        xid = app_focus_window(pid)
        return (handle_for(pid, xid), window_name(xid)) if xid else None
    frame = frame_for(pid, 0)
    return (handle_for(pid, 0, frame), clipped(safe(frame.get_name, ""))) if frame is not None else None

def target_object(pid):
    bundle = bundle_id(pid)
    result = {"pid": pid, "bundleID": bundle or "unknown", "appName": app_name(pid, bundle)}
    focused = focus_window(pid)
    if focused:
        result["windowID"], result["windowName"] = focused
    return result

def live(target):
    pid, bundle = int(target.get("pid") or 0), target.get("bundleID")
    if pid <= 0 or not alive(pid) or bundle_id(pid) != bundle:
        return 0
    return pid

def foreground_pid():
    if x11:
        window = active_window()
        return window_pid(window) if window else 0
    for app in atspi_apps():
        if any(states(f)("ACTIVE") for f in frames(app)):
            return safe(app.get_process_id, 0)
    return 0

NEEDS_FRONT = "This action needs the app in front and another app is in front; no input was sent. Observe, press and setValue work while the app is in the background; ask the user to bring the app forward for this one"
def running(target, foreground=False):
    if cancelled:
        fail("Native operation cancelled; effects may be partial")
    pid = live(target)
    if not pid:
        fail("Computer target changed or exited; start a new session")
    if foreground and foreground_pid() != pid:
        fail(NEEDS_FRONT)
    return pid

WINDOW_CHANGED = "Selected window changed: another window of the app has focus. In computer_code call tools.windows({}) then tools.selectWindow({windowID}) and observe, or start a new session"
def selected(target):
    """(pid, root, xid): the session's window as an AT-SPI frame (or None), or the app itself when no window of it has focus."""
    pid = running(target)
    focused = focus_window(pid)
    wanted = target.get("windowID")
    entry = window_handles.get(wanted) if wanted else None
    if entry is not None and entry["pid"] != pid:
        entry = None
    if focused is None:
        return pid, None, 0
    if wanted and entry is None:
        fail(WINDOW_CHANGED)
    if wanted and focused[0] != wanted:
        app = atspi_app(pid)
        still_open = (entry["xid"] in app_windows(pid)) if entry["xid"] else (entry["frame"] is not None and app is not None and any(f == entry["frame"] for f in frames(app)))
        if still_open:
            fail(WINDOW_CHANGED)
    chosen = window_handles[focused[0]]
    frame = chosen["frame"] if chosen["frame"] is not None and not chosen["xid"] else frame_for(pid, chosen["xid"])
    if frame is not None:
        chosen["frame"] = frame
    return pid, frame, chosen["xid"]

# ---------------------------------------------------------------- observation

references = {}
stable_ids = {}
node_counter = [__import__("random").randint(100, 899) * 1000]
WALK_BUDGET, MAX_DEPTH = 2.0, 32

def next_id():
    node_counter[0] += 1
    return "0.%d" % node_counter[0]

def window_node(pid, xid, name, depth=0, app_scope=False):
    box = geometry(xid) if xid and x11 else None
    node = {"id": "0" if not app_scope else next_id(), "role": "AXWindow", "name": clipped(name), "states": ["enabled"], "actions": [], "depth": depth}
    if box:
        node["bounds"] = box
        if not WAYLAND and not app_scope:
            node["actions"] = ["click", "key", "scroll"]
    if app_scope and xid and window_hidden(xid):
        node["states"].append("minimized")
    return node

def walk(pid, frame, xid):
    references.clear()
    nodes, seen, budget = [], {}, {"bytes": 0, "truncated": False}
    deadline = time.time() + WALK_BUDGET
    known = stable_ids.get(pid, {})
    def visit(element, depth, secure_above):
        if len(nodes) >= 500 or depth > MAX_DEPTH or budget["bytes"] >= 58000 or time.time() > deadline or cancelled:
            budget["truncated"] = True
            return
        has = states(element)
        role = role_of(element, has)
        if depth == 0:
            role = "AXWindow"
        secure = secure_above or role == "AXSecureTextField"
        enabled = has("ENABLED") or has("SENSITIVE") or role in ("AXWindow", "AXGroup", "AXScrollArea", "AXTextArea", "AXWebArea")
        name = clipped(safe(element.get_name, "") or safe(element.get_description, ""))
        key = element
        node_id = "0" if depth == 0 else known.get(key) or next_id()
        seen[key] = node_id
        box = extents(element)
        if depth == 0 and xid and x11:
            box = geometry(xid) or box
        actions = []
        if enabled and not secure:
            if press_index(element) >= 0:
                actions.append("press")
            textual = role in TEXTUAL
            if textual and editable(element, has):
                actions.append("setValue")
            if box is not None and x11:
                actions += ["click", "key", "scroll", "drag"]
            if textual and editable(element, has):
                actions.append("typeText")
        node = {"id": node_id, "role": role, "name": "" if secure else name, "states": (["enabled"] if enabled else []) + (["focused"] if has("FOCUSED") else []), "actions": actions, "depth": depth}
        value = "" if secure else element_text(element) if role in TEXTUAL or role in ("AXSlider", "AXIncrementor", "AXProgressIndicator", "AXCheckBox") else ""
        if secure:
            node["secure"] = True
            node["states"] = ["secure"]
        elif value:
            node["value"] = clipped(value)
        if box is not None:
            node["bounds"] = box
        length = len(json.dumps(node))
        if budget["bytes"] + length > 58000:
            budget["truncated"] = True
            return
        budget["bytes"] += length
        nodes.append(node)
        if secure:
            return
        references[node_id] = {"element": element, "signature": signature(element), "stable": signature(element, False), "frame": frame, "pid": pid, "xid": xid, "root": depth == 0}
        for child in children(element):
            if len(nodes) >= 500 or budget["bytes"] >= 58000:
                budget["truncated"] = True
                break
            visit(child, depth + 1, secure)
    visit(frame, 0, False)
    stable_ids[pid] = seen
    return nodes, budget["truncated"]

def observe(target):
    pid, frame, xid = selected(target)
    if frame is None and xid:
        # No accessibility tree for this window (AT-SPI is off or the app does not offer one): the window itself, for a screenshot.
        references.clear()
        node = window_node(pid, xid, window_name(xid))
        references["0"] = {"element": None, "signature": "", "stable": "", "frame": None, "pid": pid, "xid": xid, "root": True}
        return {"nodes": [node], "truncated": False}
    if frame is None:
        references.clear()
        app = {"id": "0", "role": "AXApplication", "name": app_name(pid, bundle_id(pid)), "states": ["enabled"], "actions": [] if WAYLAND or not x11 else ["key"], "depth": 0}
        nodes = [app]
        for xid_ in app_windows(pid):
            node = window_node(pid, xid_, window_name(xid_), 1, app_scope=True)
            references[node["id"]] = {"element": None, "signature": "", "stable": "", "frame": None, "pid": pid, "xid": xid_, "root": False, "window": True}
            nodes.append(node)
        return {"nodes": nodes, "truncated": False, "scope": "app"}
    nodes, truncated = walk(pid, frame, xid)
    return {"nodes": nodes, "truncated": truncated}

# ---------------------------------------------------------------- input (X11)

KEYSYMS = {"tab": 0xff09, "escape": 0xff1b, "enter": 0xff0d, "space": 0x20, "left": 0xff51, "up": 0xff52, "right": 0xff53, "down": 0xff54,
           "backspace": 0xff08, "delete": 0xffff, "home": 0xff50, "end": 0xff57, "pageUp": 0xff55, "pageDown": 0xff56}
MODIFIERS = {"shift": 0xffe1, "control": 0xffe3, "command": 0xffe3, "option": 0xffe9}

class Held(object):
    def __init__(self):
        self.held = []
    def hold(self, release):
        self.held.append(release)
    def release(self):
        if self.held:
            self.held.pop()()
    def release_all(self):
        while self.held:
            self.release()
held = Held()

def need_input():
    if WAYLAND:
        fail(NO_WAYLAND)
    if not x11 or not xtst:
        fail("Keyboard and pointer input need X11 with the XTest extension (libxtst6); no input was sent")

def keycode(keysym):
    return x11.XKeysymToKeycode(display, keysym)

scratch = [0]
def scratch_keycode():
    if scratch[0]:
        return scratch[0]
    low, high, per = c_int(), c_int(), c_int()
    x11.XDisplayKeycodes(display, byref(low), byref(high))
    mapping = x11.XGetKeyboardMapping(display, low.value, high.value - low.value + 1, byref(per))
    try:
        for code in range(high.value, low.value - 1, -1):
            if all(mapping[(code - low.value) * per.value + i] == 0 for i in range(per.value)):
                scratch[0] = code
                return code
    finally:
        x11.XFree(mapping)
    fail("No free key code to type this character; nothing more was typed")

def key_event(code, down):
    xtst.XTestFakeKeyEvent(display, code, 1 if down else 0, 0)

def tap(keysym, modifiers=()):
    """One key with its modifiers, pressed and released through XTest; any key left down is released whatever happens."""
    codes = [keycode(MODIFIERS[m]) for m in modifiers if m in MODIFIERS]
    code, shift, remapped = keycode(keysym), False, False
    if code:
        shift = x11.XkbKeycodeToKeysym(display, code, 0, 0) != keysym and x11.XkbKeycodeToKeysym(display, code, 0, 1) == keysym
    else:
        code, remapped = scratch_keycode(), True
        symbols = (c_ulong * 1)(keysym)
        x11.XChangeKeyboardMapping(display, code, 1, symbols, 1)
        x11.XSync(display, 0)
    if shift:
        codes.append(keycode(MODIFIERS["shift"]))
    try:
        for modifier in codes:
            effect(); key_event(modifier, True)
            held.hold(lambda m=modifier: key_event(m, False))
        effect(); key_event(code, True)
        held.hold(lambda: key_event(code, False))
        held.release_all()
    finally:
        held.release_all()
        if remapped:
            x11.XSync(display, 0)
            time.sleep(0.01)
            x11.XChangeKeyboardMapping(display, code, 1, (c_ulong * 1)(0), 1)
        x11.XFlush(display)

def char_keysym(char):
    point = ord(char)
    if char == "\n": return 0xff0d
    if char == "\t": return 0xff09
    if 0x20 <= point <= 0x7e or 0xa0 <= point <= 0xff: return point
    return 0x01000000 + point

def pointer():
    r, c, rx, ry, wx, wy, mask = Window(), Window(), c_int(), c_int(), c_int(), c_int(), c_uint()
    x11.XQueryPointer(display, root(), byref(r), byref(c), byref(rx), byref(ry), byref(wx), byref(wy), byref(mask))
    return rx.value, ry.value

def move(x, y):
    xtst.XTestFakeMotionEvent(display, -1, int(x), int(y), 0)
    # Synced, not only flushed: the server has moved the pointer before the reply says so.
    x11.XSync(display, 0)

def button(number, down):
    xtst.XTestFakeButtonEvent(display, number, 1 if down else 0, 0)
    x11.XSync(display, 0)

# ---------------------------------------------------------------- indicator and input lease

lease = [None]
def acquire_lease():
    if lease[0] is not None:
        return
    path = "/tmp/mendcode-computer-%d.lock" % os.getuid()
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    info = os.fstat(fd)
    try:
        if info.st_uid != os.getuid():
            fail("Cannot acquire exclusive computer input lease")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except (OSError, Failure):
        os.close(fd)
        fail("Another MendCode process owns computer input")
    lease[0] = fd

def release_lease():
    if lease[0] is not None:
        fcntl.flock(lease[0], fcntl.LOCK_UN)
        os.close(lease[0])
        lease[0] = None

badge = {"window": 0, "gc": None, "visible": False}
program = [False]
def draw_badge():
    if not badge["visible"]:
        return
    window, gc = badge["window"], badge["gc"]
    x11.XSetForeground(display, gc, 0x0a140a)
    x11.XFillRectangle(display, window, gc, 0, 0, 104, 24)
    x11.XSetForeground(display, gc, 0x66ff80)
    x11.XDrawString(display, window, gc, 10, 16, b"MendCode", 8)
    x11.XFlush(display)

def show_badge(show):
    if show and badge["visible"]:
        acquire_lease()
        return
    if not show and program[0]:
        return
    if not show:
        if badge["visible"]:
            x11.XUnmapWindow(display, badge["window"])
            x11.XFlush(display)
        badge["visible"] = False
        release_lease()
        return
    if WAYLAND:
        fail(NO_WAYLAND)
    if not x11:
        fail("No X11 display: computer control needs an X11 session (DISPLAY is not set); no input was sent")
    acquire_lease()
    if not badge["window"]:
        screen = x11.XDefaultScreenOfDisplay(display)
        width = x11.XWidthOfScreen(screen)
        window = x11.XCreateSimpleWindow(display, root(), max(0, width - 120), 8, 104, 24, 0, 0, 0x0a140a)
        attributes = XSetWindowAttributes()
        attributes.override_redirect = 1
        x11.XChangeWindowAttributes(display, window, 1 << 9, byref(attributes))
        if xext:
            # An empty input shape: clicks pass through the indicator to whatever is under it.
            xext.XShapeCombineRectangles(display, window, 2, 0, 0, None, 0, 0, 0)
        badge["window"], badge["gc"] = window, x11.XCreateGC(display, window, 0, None)
    x11.XMapRaised(display, badge["window"])
    badge["visible"] = True
    x11.XSync(display, 0)
    draw_badge()

# ---------------------------------------------------------------- actions

def validate(ref, target, stable=False):
    pid, frame, xid = selected(target)
    element = ref["element"]
    if ref["pid"] != pid or (ref["frame"] is not None and frame != ref["frame"]) or (ref["root"] and ref["xid"] != xid):
        fail("Semantic node changed, is secure, or is stale; observe again")
    if element is None:
        return
    has = states(element)
    if not descendant(element, frame) or role_of(element, has) == "AXSecureTextField" or not (has("ENABLED") or has("SENSITIVE") or role_of(element, has) in ("AXWindow", "AXGroup", "AXScrollArea", "AXTextArea", "AXWebArea")):
        fail("Semantic node changed, is secure, or is stale; observe again")
    if signature(element, not stable) != (ref["stable"] if stable else ref["signature"]):
        fail("Semantic node changed, is secure, or is stale; observe again")

def reference(node_id, target):
    ref = references.get(node_id)
    if ref is None:
        fail("Semantic node is stale; observe again")
    validate(ref, target)
    return ref

def bounds_of(ref):
    if ref["element"] is None:
        return geometry(ref["xid"]) if ref["xid"] and x11 else None
    box = extents(ref["element"])
    if ref["root"] and ref["xid"] and x11:
        box = geometry(ref["xid"]) or box
    return box

def center(ref):
    box = bounds_of(ref)
    if box is None:
        fail("Node has no screen bounds")
    return box["x"] + box["width"] / 2.0, box["y"] + box["height"] / 2.0

def text_role(ref):
    return ref["element"] is not None and role_of(ref["element"], states(ref["element"])) in TEXTUAL

def grab_focus(ref):
    # Only when it is not focused yet: focusing a text field again selects all of its text.
    element = ref["element"]
    if element is not None and "Component" in interfaces(element) and not states(element)("FOCUSED"):
        safe(Atspi.Component.grab_focus, False, element)

def focused_field(pid):
    """The element that has the keyboard focus in the app's active window, or None when the app does not tell."""
    app = atspi_app(pid) if Atspi is not None else None
    for frame in frames(app) if app is not None else []:
        if not states(frame)("ACTIVE"):
            continue
        stack, visited = [frame], 0
        while stack and visited < 3000:
            element = stack.pop()
            visited += 1
            if element is not frame and states(element)("FOCUSED"):
                return element
            stack.extend(children(element)[:200])
    return None

def refuse_secure_focus(pid):
    """Real keys go to whatever has the focus in the app, not to the node named: never to a password, nor to a field nothing is known of."""
    deadline = time.time() + 0.4
    while True:
        element = focused_field(pid)
        # A focus that just moved takes a moment to show.
        if element is not None or time.time() > deadline:
            break
        time.sleep(0.05)
    if element is None or role_of(element, states(element)) == "AXSecureTextField":
        fail("A secure field has the keyboard focus, or the app does not say which field has it, so no key was sent")

def own_point(x, y, pid, xid):
    """The window that would take a click here is the app's: one of another app may lie over it, also while the app has the focus."""
    window = root()
    for _ in range(32):
        left, top, child = c_int(), c_int(), Window()
        if not x11.XTranslateCoordinates(display, root(), window, int(x), int(y), byref(left), byref(top), byref(child)) or not child.value:
            break
        window = child.value
        leader = prop(window, "WM_CLIENT_LEADER")
        # A window manager's frame has a process of its own: the app's window is inside it.
        if window == xid or window_pid(window) == pid or (leader and window_pid(int(leader[0])) == pid):
            return
    fail("Another app's window covers this point, so no pointer input was sent to it; move that window away and observe again")

def perform(step, target):
    global last_rung
    ref, data, name = step["ref"], step["input"], step["name"]
    last_rung = "accessibility" if name in ("press", "setValue") else "system_input"
    validate(ref, target, step.get("stable", False))
    element = ref["element"]
    try:
        if name == "press":
            index = press_index(element) if element is not None else -1
            if index < 0:
                fail("The node offers no press action; nothing was sent")
            effect()
            if not safe(Atspi.Action.do_action, False, element, index):
                fail("The press action failed; inspect the target before retrying")
            return
        if name == "setValue" or (name == "typeText" and element is not None and editable(element, states(element))):
            value = data.get("value")
            if not text_role(ref) or not isinstance(value, str) or not editable(element, states(element)):
                fail("Not a writable text node")
            effect()
            if name == "setValue":
                ok = safe(Atspi.EditableText.set_text_contents, False, element, value)
            else:
                # The length is in UTF-8 bytes, as AT-SPI counts it.
                # Inserted at the caret through the text's own interface: no keyboard, no clipboard, nothing else moves.
                caret = safe(Atspi.Text.get_caret_offset, -1, element)
                if caret < 0:
                    caret = safe(Atspi.Text.get_character_count, 0, element)
                ok = safe(Atspi.EditableText.insert_text, False, element, caret, value, len(value.encode("utf-8")))
            last_rung = "accessibility"
            if not ok:
                fail("The text change was refused by the app; inspect the target before retrying")
            if name == "setValue":
                deadline = time.time() + 1
                while element_text(element)[:len(value)] != value[:300] and time.time() < deadline:
                    time.sleep(0.05)
                if element_text(element)[:len(value)] != value[:300]:
                    fail("The value was accepted but not confirmed; observe before retrying")
            return
        plain = name == "click" and data.get("button") != "right" and int(data.get("count") or 1) == 1
        if plain and element is not None and press_index(element) >= 0 and role_of(element, states(element)) not in TEXTUAL + ("AXSlider", "AXScrollBar"):
            # A plain click on something that can be pressed is pressed: nothing moves and the app may stay behind others.
            last_rung = "accessibility"
            effect()
            if not safe(Atspi.Action.do_action, False, element, press_index(element)):
                fail("The press action on the clicked element failed; observe before retrying")
            return
        need_input()
        running(target, foreground=True)
        if name in ("key", "typeText"):
            grab_focus(ref)
            time.sleep(0.03)
            pid = running(target, foreground=True)
            refuse_secure_focus(pid)
            if name == "key":
                key = data.get("key") or ""
                keysym = KEYSYMS.get(key) or (ord(key) if len(key) == 1 else 0)
                if not keysym:
                    fail("Unsupported key")
                tap(keysym, data.get("modifiers") or [])
            else:
                value = data.get("value")
                if not isinstance(value, str):
                    fail("Not a text input")
                for char in value:
                    if cancelled:
                        fail("Typing was cancelled; the result may be partial")
                    if foreground_pid() != pid:
                        fail("Another app came to the front while typing; no more was sent and the result is partial")
                    tap(char_keysym(char))
                    if char == "\n":
                        # Enter may move the focus to another field.
                        refuse_secure_focus(pid)
            return
        x, y = center(ref)
        pid, xid = running(target, foreground=True), ref["xid"]
        own_point(x, y, pid, xid)
        before = pointer()
        try:
            if name == "scroll":
                amount, direction = min(1000, max(1, int(data.get("amount") or 300))), data.get("direction") or "down"
                number = {"up": 4, "down": 5, "left": 6, "right": 7}.get(direction, 5)
                effect(); move(x, y)
                for _ in range(max(1, amount // 50)):
                    button(number, True); button(number, False)
                return
            if name == "click":
                number = 3 if data.get("button") == "right" else 1
                effect(); move(x, y)
                for index in range(min(2, max(1, int(data.get("count") or 1)))):
                    if index:
                        own_point(x, y, pid, xid)
                    button(number, True)
                    held.hold(lambda n=number: button(n, False))
                    held.release()
                return
            if name == "drag":
                destination = step["destination"]
                validate(destination, target, step.get("destination_stable", False))
                ex, ey = center(destination)
                own_point(ex, ey, pid, destination["xid"])
                effect(); move(x, y)
                button(1, True)
                held.hold(lambda: button(1, False))
                for index in range(1, 19):
                    t = index / 18.0
                    eased = t * t * (3 - 2 * t)
                    move(x + (ex - x) * eased, y + (ey - y) * eased)
                    time.sleep(1 / 60.0)
                held.release()
                return
        finally:
            held.release_all()
            # The user's own pointer goes back where it was, checked: a move right after a button release was seen to be dropped.
            for _ in range(5 if effect_started else 0):
                move(*before)
                if pointer() == before:
                    break
                time.sleep(0.02)
        fail("Unsupported native action")
    finally:
        held.release_all()

def resolve_step(data, target):
    node_id, name = data.get("nodeID"), data.get("action")
    if not isinstance(node_id, str) or not isinstance(name, str):
        fail("Invalid action")
    ref = reference(node_id, target)
    destination = None
    if name == "drag":
        if not isinstance(data.get("toNodeID"), str):
            fail("Drag requires a destination node")
        destination = reference(data["toNodeID"], target)
    return {"name": name, "input": data, "node": node_id, "ref": ref, "destination": destination}

def require_control():
    if not badge["visible"] or lease[0] is None:
        fail("Visible control indicator or input lease is missing")

def action(target, data):
    require_control()
    step = resolve_step(data, target)
    # Every handle is consumed before the effect, also when it fails part way.
    references.clear()
    perform(step, target)
    return {"dispatched": True, "method": last_rung}

def batch(target, steps):
    global effect_started
    require_control()
    if not 1 <= len(steps) <= 16:
        fail("A batch holds 1 to 16 steps")
    resolved = [resolve_step(step, target) for step in steps]
    references.clear()
    results, acted, posted = [], set(), False
    for index, step in enumerate(resolved):
        effect_started = False
        if posted:
            time.sleep(0.05)
        step["stable"] = step["node"] in acted
        destination = step["input"].get("toNodeID")
        step["destination_stable"] = destination in acted if destination else False
        try:
            perform(step, target)
        except Failure as error:
            results.append({"index": index, "outcome": "unknown" if effect_started else "failed", "error": error.message})
            break
        results.append({"index": index, "outcome": "dispatched", "method": last_rung})
        acted.add(step["node"])
        if destination:
            acted.add(destination)
        posted = step["name"] not in ("press", "setValue")
    effect_started = False
    return results

# ---------------------------------------------------------------- screenshots

def png(width, height, rows):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    raw = b"".join(b"\0" + row for row in rows)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")

def capture(data):
    if WAYLAND:
        fail(NO_WAYLAND)
    if not x11:
        fail("No X11 display: screenshots need an X11 session (DISPLAY is not set)")
    screen = x11.XDefaultScreenOfDisplay(display)
    full = geometry(root()) or {"x": 0, "y": 0, "width": float(x11.XWidthOfScreen(screen)), "height": 0}
    region = data.get("region")
    if data.get("windowID") is not None:
        window = int(data["windowID"])
        if window not in client_windows():
            fail("No on-screen window has the X11 window ID %d; capture the screen with no arguments, or a region such as an observed window's bounds" % window)
        region = geometry(window)
        if region is None:
            fail("The window has no geometry")
    left, top = int(region["x"]) if region else 0, int(region["y"]) if region else 0
    width, height = (int(region["width"]), int(region["height"])) if region else (int(full["width"]), int(full["height"]))
    right, bottom = min(int(full["width"]), left + width), min(int(full["height"]), top + height)
    left, top = max(0, left), max(0, top)
    if right <= left or bottom <= top:
        fail("The region is outside the screen")
    width, height = right - left, bottom - top
    image = x11.XGetImage(display, root(), left, top, width, height, 0xffffffff, 2)
    if not image:
        fail("The X server returned no image")
    try:
        info = image.contents
        if info.bits_per_pixel != 32:
            fail("Unsupported screen pixel format (%d bits per pixel)" % info.bits_per_pixel)
        stride = info.bytes_per_line
        raw = ctypes.string_at(info.data, stride * height)
        little = info.byte_order == 0
    finally:
        x11.XDestroyImage(image)
    limit = int(data.get("max") or 1280)
    scale = min(1.0, float(limit) / max(width, height))
    out_w, out_h = max(1, int(round(width * scale))), max(1, int(round(height * scale)))
    r_off, g_off, b_off = (2, 1, 0) if little else (1, 2, 3)
    columns = [int(x / scale) if scale < 1 else x for x in range(out_w)]
    columns = [min(width - 1, c) for c in columns]
    from operator import itemgetter
    picks = [itemgetter(*[c * 4 + off for c in columns]) for off in (r_off, g_off, b_off)]
    rows = []
    for y in range(out_h):
        source = min(height - 1, int(y / scale) if scale < 1 else y)
        line = raw[source * stride: source * stride + width * 4]
        rgb = bytearray(out_w * 3)
        for channel, pick in enumerate(picks):
            values = pick(line)
            rgb[channel::3] = bytes(values) if out_w > 1 else bytes([values])
        rows.append(bytes(rgb))
    path = data.get("path")
    if not isinstance(path, str):
        fail("Missing capture path")
    fd = os.open(path, os.O_WRONLY | os.O_TRUNC | os.O_NOFOLLOW)
    with os.fdopen(fd, "wb") as handle:
        handle.write(png(out_w, out_h, rows))
    return {"width": out_w, "height": out_h, "resized": scale < 1}

# ---------------------------------------------------------------- apps and windows

def listed_apps():
    pids, counts = [], {}
    for window in client_windows():
        if not normal_window(window):
            continue
        pid = window_pid(window)
        if pid:
            if pid not in counts:
                pids.append(pid)
                counts[pid] = 0
            if not window_hidden(window):
                counts[pid] += 1
    for app in atspi_apps():
        pid = safe(app.get_process_id, 0)
        shown = [f for f in frames(app) if states(f)("SHOWING")]
        if pid and pid not in counts and frames(app):
            pids.append(pid)
            counts[pid] = len(shown)
    front, own = foreground_pid(), (os.getpid(), os.getppid())
    result = []
    for pid in pids[:128]:
        if pid in own or not alive(pid):
            continue
        bundle = bundle_id(pid)
        if not bundle:
            continue
        entry = {"pid": pid, "bundleID": bundle, "appName": app_name(pid, bundle), "windows": counts.get(pid, 0)}
        if pid == front:
            entry["active"] = True
        result.append(entry)
    return result

def windows_of(target):
    pid = running(target)
    focused = focus_window(pid)
    result = []
    if x11:
        for xid in app_windows(pid)[:64]:
            entry = {"id": handle_for(pid, xid), "name": window_name(xid)}
            box = geometry(xid)
            if box:
                entry["bounds"], entry["scale"] = box, 1
            if window_hidden(xid):
                entry["minimized"] = True
            if focused and focused[0] == entry["id"]:
                entry["focused"] = True
            result.append(entry)
        return result
    app = atspi_app(pid)
    for frame in (frames(app) if app is not None else [])[:64]:
        entry = {"id": handle_for(pid, 0, frame), "name": clipped(safe(frame.get_name, ""))}
        box = extents(frame)
        if box:
            entry["bounds"] = box
        if focused and focused[0] == entry["id"]:
            entry["focused"] = True
        result.append(entry)
    return result

def select_window(target, request):
    require_control()
    pid = running(target)
    chosen = None
    wanted = request.get("windowID")
    if isinstance(wanted, str) and wanted in window_handles and window_handles[wanted]["pid"] == pid:
        chosen = wanted
    elif isinstance(request.get("nodeID"), str):
        ref = references.get(request["nodeID"])
        if ref is not None and ref["pid"] == pid and (ref.get("window") or ref["root"]):
            chosen = handle_for(pid, ref["xid"], ref["frame"])
    if chosen is None:
        fail("Unknown window: give a windowID from tools.windows({}) or the nodeID of a window in the current observation")
    entry = window_handles[chosen]
    if not entry["xid"]:
        fail(NO_WAYLAND)
    if entry["xid"] not in app_windows(pid):
        fail("Window closed")
    references.clear()
    effect()
    restored = window_hidden(entry["xid"])
    if restored:
        x11.XMapWindow(display, entry["xid"])
    if foreground_pid() == pid or restored:
        client_message(entry["xid"], "_NET_ACTIVE_WINDOW", [2, 0, 0, 0, 0])
    else:
        x11.XRaiseWindow(display, entry["xid"])
        x11.XFlush(display)
    deadline = time.time() + 1
    while time.time() < deadline and (focus_window(pid) or ("",))[0] != chosen:
        time.sleep(0.05)
    result = target_object(pid)
    confirmed = result.get("windowID") == chosen
    if not confirmed:
        result["windowID"], result["windowName"] = chosen, window_name(entry["xid"])
    return {"target": result, "focused": confirmed, "restored": restored, "minimized": window_hidden(entry["xid"])}

def installed(bundle):
    entry = desktop_index().get(bundle)
    path = shutil.which(bundle) if "/" not in bundle else None
    return entry, path

def resolve(bundle):
    for pid in [p for p in (window_pid(w) for w in client_windows()) if p] + [safe(a.get_process_id, 0) for a in atspi_apps()]:
        if pid and bundle_id(pid) == bundle and alive(pid):
            return {"pid": pid, "bundleID": bundle, "appName": app_name(pid, bundle)}
    entry, path = installed(bundle)
    if entry is None and path is None:
        fail("Application is not installed")
    return {"pid": 0, "bundleID": bundle, "appName": clipped(entry["name"] if entry and entry["name"] else bundle)}

def activate(target):
    bundle = target.get("bundleID")
    if not isinstance(bundle, str):
        fail("Missing bundle ID")
    if int(target.get("pid") or 0) > 0:
        # A running app is only identified: nothing of it changes, so an observe-only session needs no indicator.
        return target_object(running(target))
    if WAYLAND:
        fail(NO_WAYLAND)
    require_control()
    entry, path = installed(bundle)
    if path is None and entry is not None and entry["exec"]:
        path = shutil.which(entry["exec"])
    if path is None:
        fail("Application is not installed")
    effect()
    try:
        subprocess.Popen([path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
    except OSError:
        fail("Application launch failed; it may have opened. Inspect before retrying.")
    deadline = time.time() + 8
    while time.time() < deadline:
        for window in client_windows():
            pid = window_pid(window)
            if pid and bundle_id(pid) == bundle and normal_window(window):
                time.sleep(0.2)
                return target_object(pid)
        time.sleep(0.1)
    fail("Application launch failed or timed out; it may have opened. Inspect before retrying.")

def navigation(request):
    need_input()
    pid = int(request.get("pid") or 0)
    if not pid or foreground_pid() != pid:
        fail("Foreground application changed; capture again")
    key = request.get("key") or ""
    if key not in KEYSYMS:
        fail("Unsupported key")
    refuse_secure_focus(pid)
    require_control()
    tap(KEYSYMS[key])
    return {"method": "system_input"}

def dispatch(request):
    name = request.get("method")
    target = request.get("target") or {}
    if name == "ping":
        return {"pid": os.getpid(), "trusted": True, "x11": bool(x11), "xtest": bool(xtst), "atspi": Atspi is not None, "wayland": WAYLAND}
    if name == "foreground":
        pid = foreground_pid()
        if not pid:
            fail("No identifiable foreground app")
        return target_object(pid)
    if name == "apps":
        return listed_apps()
    if name == "resolve":
        if not isinstance(request.get("bundleID"), str):
            fail("Missing bundle ID")
        return resolve(request["bundleID"])
    if name == "activate":
        return activate(target)
    if name == "windows":
        return windows_of(target)
    if name == "selectWindow":
        return select_window(target, request)
    if name == "reopen":
        fail("Asking an app to reopen its window is available on macOS only; nothing was sent. Start the app again with its bundleID, or press a menu item")
    if name == "identify":
        pid = live(target)
        return target_object(pid) if pid else None
    if name == "observe":
        return observe(target)
    if name == "batch":
        return batch(target, request.get("steps") or [])
    if name == "action":
        return action(target, request.get("input") or {})
    if name == "navigation":
        return navigation(request)
    if name == "program":
        if request.get("active") is True:
            if program[0]:
                fail("Another native computer program is running")
            running(target)
            show_badge(True)
            program[0] = True
        else:
            program[0] = False
            release_lease()
        return {"active": program[0]}
    if name == "indicator":
        show_badge(request.get("visible") is True)
        return {"visible": badge["visible"]}
    if name == "release":
        held.release_all()
        references.clear()
        pid = int(target.get("pid") or 0)
        for key in [k for k, v in window_handles.items() if v["pid"] == pid]:
            window_handles.pop(key)
        stable_ids.pop(pid, None)
        if not program[0]:
            show_badge(False)
        return {"released": True}
    if name == "capture":
        return capture(request)
    fail("Unknown native method")

def main():
    global effect_started
    stdin = sys.stdin.buffer
    pending, discarding = b"", False
    x_fd = x11.XConnectionNumber(display) if x11 else None
    while not cancelled:
        if b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            if discarding:
                discarding = False
                line = b""
        else:
            watched = [stdin] + ([x_fd] if x_fd is not None else [])
            try:
                ready, _, _ = select.select(watched, [], [], 0.25 if badge["visible"] else None)
            except (InterruptedError, OSError):
                continue
            if x_fd is not None:
                while x11.XPending(display):
                    event = XEvent()
                    x11.XNextEvent(display, byref(event))
                draw_badge()
            if stdin not in ready:
                continue
            chunk = os.read(stdin.fileno(), 65536)
            if not chunk:
                break
            pending += chunk
            if len(pending) > 131072 and b"\n" not in pending:
                pending, discarding = b"", True
            continue
        effect_started = False
        try:
            try:
                request = json.loads(line.decode("utf-8")) if line and len(line) <= 131072 else None
            except ValueError:
                request = None
            if not isinstance(request, dict):
                fail("Invalid bounded JSON request")
            reply = {"ok": True, "value": dispatch(request)}
        except Failure as error:
            reply = {"ok": False, "error": error.message[:4000], "delivery": "unknown" if effect_started else "not_delivered"}
            if error.code:
                reply["code"] = error.code
        except Exception as error:
            reply = {"ok": False, "error": ("Native computer operation failed: %s" % error)[:4000], "delivery": "unknown" if effect_started else "not_delivered"}
        sys.stdout.write(json.dumps(reply, sort_keys=True) + "\n")
        sys.stdout.flush()
    held.release_all()
    program[0] = False
    try:
        if x11:
            show_badge(False)
    except Failure:
        pass

if __name__ == "__main__":
    main()
