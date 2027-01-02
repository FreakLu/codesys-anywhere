# This worker has no Bridge queue dependency. stdin is a narrow, line-based
# protocol. No workspace text is evaluated or passed to a command interpreter.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -ReferencedAssemblies Accessibility -Namespace CA -Name Dialog -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
[DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
[DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, uint id, ref Guid g, [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible acc);
delegate bool Visitor(IntPtr h, IntPtr arg);
[DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr arg);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder name, int capacity);
// MainWindowHandle can point at SysShadow instead of the disabled owner.
public static IntPtr BlockedRoot(int process) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr unused) {
        int pid;
        GetWindowThreadProcessId(h, out pid);
        if (pid == process && IsWindowVisible(h) && !IsWindowEnabled(h) && GetWindow(h,4) == IntPtr.Zero) {
            var cls = new System.Text.StringBuilder(256);
            GetClassName(h,cls,cls.Capacity);
            if (cls.ToString() == "SysShadow") return true;
            if (found != IntPtr.Zero) { found = (IntPtr)(-1); return false; }
            found = h;
        }
        return true;
    }, IntPtr.Zero);
    return found;
}
static Accessibility.IAccessible Client(int h) {
    Guid g = typeof(Accessibility.IAccessible).GUID;
    Accessibility.IAccessible a;
    Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow((IntPtr)h, 0xfffffffc, ref g, out a));
    return a;
}
public static string Label(int h, int role) {
    var a = Client(h);
    if ((int)a.get_accRole(0) != role || ((int)a.get_accState(0) & 1) != 0) return null;
    return a.get_accName(0);
}
public static void Press(int parent, int h, string expected) {
    var a = Client(h);
    if (GetAncestor((IntPtr)h, 2) != (IntPtr)parent || !IsWindowEnabled((IntPtr)parent)
        || (int)a.get_accRole(0) != 43 || a.get_accName(0) != expected
        || ((int)a.get_accState(0) & 1) != 0 || String.IsNullOrEmpty(a.get_accDefaultAction(0)))
        throw new InvalidOperationException();
    a.accDoDefaultAction(0);
}
'@

$ide = Get-Process -Id ([int]$env:CA_DIALOG_PID)
if ($ide.Name -ne 'CODESYS' -or $ide.SessionId -ne (Get-Process -Id $PID).SessionId) { exit 2 }
$children = [System.Windows.Automation.TreeScope]::Children
$window = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)
$pattern = [System.Windows.Automation.WindowPattern]::Pattern

function OwnedModal($parent) {
    $wins = $parent.FindAll($children, $window)
    if ($wins.Count -ne 1) { return }
    $child = $wins[0]
    $x = $child.Current
    if ($x.ProcessId -eq $ide.Id -and !$x.IsOffscreen -and
        [CA.Dialog]::GetWindow([intptr]$x.NativeWindowHandle,4).ToInt32() -eq $parent.Current.NativeWindowHandle -and
        $child.GetCurrentPattern($pattern).Current.IsModal) { return $child }
}

# Only the two inspected SP18 information screens have actionable signatures.
# Never read edit controls, arbitrary dialog bodies or list items.
function GetSnapshot {
    $root = [CA.Dialog]::BlockedRoot($ide.Id)
    if ($root -eq [intptr]::Zero) { return @{key='none'} }
    $unknown = @{key='blocked'}
    if ($root -eq [intptr](-1)) { return $unknown }
    try {
        $main = [System.Windows.Automation.AutomationElement]::FromHandle($root)
        if ($main.Current.ProcessId -ne $ide.Id) { return $unknown }
        $about = OwnedModal $main
        if (!$about -or $about.Current.Name -cne '关于') { return $unknown }
        $active = $about
        $kind = 'about'
        $label = '版本信息...'
        $other = '许可信息...'
        if (!$about.Current.IsEnabled) {
            $active = OwnedModal $about
            if (!$active -or $active.Current.Name -cne '详细版本信息') { return $unknown }
            $kind = 'version'
            $label = '关闭(C)'
            $other = '导出(E)...'
        }
        if (!$active.Current.IsEnabled -or $active.Current.FrameworkId -ne 'WinForm') { return $unknown }
        $all = $active.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        $buttons = @()
        $match = 0
        $identified = $false
        foreach ($a in $all) {
            $x = $a.Current
            if ($x.ProcessId -ne $ide.Id -or $x.IsPassword -or $x.ControlType -eq [System.Windows.Automation.ControlType]::Edit -or
                $x.ClassName -match 'EDIT|RichText|TextBox') { return $unknown }
            if ($x.IsOffscreen -or !$x.NativeWindowHandle) { continue }
            if ($x.ClassName -match '^WindowsForms10\.BUTTON\.') {
                $name = [CA.Dialog]::Label($x.NativeWindowHandle,43)
                $buttons += $name
                if ($name -ceq $label) { $match = $x.NativeWindowHandle }
            } elseif ($kind -eq 'about' -and $x.ClassName -match '^WindowsForms10\.STATIC\.') {
                if ([CA.Dialog]::Label($x.NativeWindowHandle,41) -ceq 'CODESYS V3.5 SP18 Patch 6 + (64-bit)') { $identified = $true }
            } elseif ($kind -eq 'version' -and $x.ClassName -match '^(WindowsForms10\.)?SysListView32(\.|$)') { $identified = $true }
        }
        if (!$identified -or !$match -or $buttons.Count -ne 2 -or $buttons -cnotcontains $other) { return $unknown }
        $h = $active.Current.NativeWindowHandle
        return @{key=($kind,$root,$about.Current.NativeWindowHandle,$h,$match -join ':'); element=$active; hwnd=$h; button=$match; label=$label}
    } catch { return $unknown }
}

while ($null -ne ($request = [Console]::ReadLine())) {
    if ($ide.HasExited) { break }
    $snap = GetSnapshot
    if ($request -ne 'poll') {
        try {
            if ($snap.key -match '^about:' -and $request -ceq ('dismiss ' + $snap.key)) {
                $snap.element.GetCurrentPattern($pattern).Close()
            } elseif (($snap.key -match '^about:' -and $request -ceq ('open ' + $snap.key)) -or
                      ($snap.key -match '^version:' -and $request -ceq ('back ' + $snap.key))) {
                [CA.Dialog]::Press($snap.hwnd, $snap.button, $snap.label)
            } else { throw 'stale' }
            Start-Sleep -Milliseconds 350
            $snap = GetSnapshot
        } catch { [Console]::WriteLine('rejected'); continue }
    }
    [Console]::WriteLine($snap.key)
}
