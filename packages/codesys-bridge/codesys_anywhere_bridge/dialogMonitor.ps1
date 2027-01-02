# Dedicated file transport, independent of the CODESYS UI timer.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -ReferencedAssemblies Accessibility -Namespace CA -Name Dialog -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
[DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
[DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, uint id, ref Guid g, [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible acc);
[DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern bool MoveFileEx(string from, string to, int flags);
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
        if (pid == process && IsWindowVisible(h) && !IsWindowEnabled(h) && !IsWindowVisible(GetWindow(h,4))) {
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


# The structure must be fully understood before any text leaves this process.
# Unknown buttons, editable fields, credential prompts and device operations
# fall back to the native IDE. Never use screen coordinates or keyboard input.
function SimpleDialog($first, $root) {
    $blocked = @{key='blocked'}
    $d = $first
    for ($i=0; $i -lt 4 -and !$d.Current.IsEnabled; $i++) {
        $d = OwnedModal $d
        if (!$d) { return $blocked }
    }
    $x = $d.Current
    if (!$x.IsEnabled -or !$x.NativeWindowHandle -or $x.IsOffscreen) { return $blocked }
    $title = $x.Name
    $danger = '\?|？|\brun\b|shutdown|reboot|enable|disable|restart|execute|acknowledge|confirm|import|export|password|credential|security|certificate|sign.in|log.?in|log.?out|user.name|license|access|permission|token|secret|auth|device|gateway|controller|runtime|plc|download|online|upload|start|reset|stop|restart|force|write|save|delete|replace|remove|install|upgrade|update|convert|overwrite|apply|activate|firmware|deploy|connect|确认|是否|重启|关机|导入|导出|网络|密码|口令|账户|用户|证书|登录|权限|授权|许可|密钥|认证|安全|设备|网关|控制器|下载|上传|启[用动]|运行|停[止机]|复位|重置|写入|强制|在线|连接|更改|修改|删除|保存|覆盖|安装|升级|更新|转换|激活|执行|部署|应用|[A-Za-z]:[\\/]|\\\\|://|@|\b\d{1,3}(\.\d{1,3}){3}\b|[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]'
    if (!$title -or $title.Length -gt 120 -or $title -match $danger) { return $blocked }
    $all=$d.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    if ($all.Count -gt 48) { return $blocked }
    $text=@()
    $options=@()
    $refs=@()
    $ids=@()
    foreach ($el in $all) {
        $c=$el.Current
        $type=$c.ControlType.ProgrammaticName
        if ($c.ProcessId -ne $ide.Id -or $c.IsPassword -or $type -eq 'ControlType.Edit' -or $c.ClassName -match 'edit|textbox|password') { return $blocked }
        if ($c.IsOffscreen) { continue }
        $cls=($c.ClassName -replace '^WindowsForms10\.','' -split '\.')[0]
        $native=$c.NativeWindowHandle
        $wpf=$c.FrameworkId -eq 'WPF'
        if ($wpf -and $type -eq 'ControlType.Text') {
            if ([System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($el).Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) { continue }
            $line=$c.Name
        } elseif ($cls -eq 'STATIC' -and $native) {
            $line=[CA.Dialog]::Label($native,41)
        } elseif (($cls -eq 'BUTTON' -and $native) -or ($wpf -and $type -eq 'ControlType.Button')) {
            if (!$c.IsEnabled) { return $blocked }
            if ($wpf) {
                $inv=$el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
                $name=$c.Name
                $ids+=($el.GetRuntimeId() -join '.')
            } else {
                $inv=$null
                $name=[CA.Dialog]::Label($native,43)
                $ids+=[string]$native
            }
            $choice=($name -replace '&|\([A-Za-z]\)|[.…]+$','').Trim()
            if ($choice -notmatch '^(OK|Close|Cancel|Back|Details|More details|Show details|Hide details|Help|确定|知道了|关闭|取消|返回|详情|详细信息|显示详细信息|隐藏详细信息|帮助)$' -or
                $options -contains $choice -or $options.Count -ge 6) { return $blocked }
            $options+=$choice
            $refs+=@(@{name=$name;handle=$native;invoke=$inv;control=$el})
            continue
        } elseif ($type -in 'ControlType.TitleBar','ControlType.MenuBar' -and $cls -eq '') { continue }
        else { return $blocked }
        $line=($line -replace '\r\n?',[char]10).Trim()
        if (!$line -or $line.Length -gt 700 -or $line -match $danger) { return $blocked }
        $text+=$line
    }
    $body=($text -join [char]10)
    if (!$text.Count -or !$options.Count -or $body.Length -gt 1100 -or
        ($title+' '+$body) -notmatch 'information|notice|message|warning|error|failed|completed|about|diagnostic|信息|提示|通知|警告|错误|失败|完成|关于|诊断') { return $blocked }
    $view=@{title=$title;message=$body;buttons=$options}
    $key=(@($root.ToInt32(),$x.NativeWindowHandle,$ids,$title,$text,$options) | ConvertTo-Json -Compress -Depth 5)
    return @{key=('simple:'+$key);hwnd=$x.NativeWindowHandle;view=$view;refs=$refs}
}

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
        if (!$about) { return $unknown }
        if ($about.Current.Name -cne '关于') { return SimpleDialog $about $root }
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


# One opaque ticket per exact window, control set and message. Requests never
# carry native handles, script text or arbitrary button labels.
function RunChoice($s,$action) {
    if ($s.key -match '^about:' -and $action -ceq 'dismiss') {
        $s.element.GetCurrentPattern($pattern).Close()
    } elseif (($s.key -match '^about:' -and $action -ceq 'open') -or
              ($s.key -match '^version:' -and $action -ceq 'back')) {
        [CA.Dialog]::Press($s.hwnd, $s.button, $s.label)
    } elseif ($s.view -and $action -cmatch '^pick[0-5]$') {
        $ref=$s.refs[[int]$action.Substring(4)]
        if (!$ref -or !$ref.control.Current.IsEnabled -or $ref.control.Current.IsOffscreen) { throw 'stale' }
        if ($ref.invoke) {
            if ($ref.control.Current.Name -cne $ref.name) { throw 'stale' }
            $ref.invoke.Invoke()
        } else { [CA.Dialog]::Press($s.hwnd,$ref.handle,$ref.name) }
    } else { throw 'stale' }
}

function NowMs { return [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
function Publish($file,$data) {
    $tmp=$file+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
    try {
        [IO.File]::WriteAllText($tmp,($data|ConvertTo-Json -Depth 6 -Compress))
        if (![CA.Dialog]::MoveFileEx($tmp,$file,1)) { throw 'busy' }
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
}

$session=$env:CA_DIALOG_SESSION
if ($session -notmatch '^[a-f0-9]{32}$') { exit 3 }
$dir=$env:CA_DIALOG_DIR
$file=[IO.Path]::Combine($dir,$session+'.json')
$request=[IO.Path]::Combine($dir,$session+'.request')
$lease=[IO.Path]::Combine($dir,$session+'.view')
$last=''
$reply=$null
$ticket=''
while (!$ide.HasExited) {
    try {
        if (([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { break }
        # Without a listening trusted UI only the anonymous blocked bit is produced.
        $watch=[Math]::Abs(([DateTime]::UtcNow-[IO.File]::GetLastWriteTimeUtc($lease)).TotalSeconds) -lt 15
        if ($watch) { $s=GetSnapshot }
        elseif ([CA.Dialog]::BlockedRoot($ide.Id) -eq [intptr]::Zero) { $s=@{key='none'} }
        else { $s=@{key='blocked'} }
        if ($last -cne $s.key) { $ticket=[guid]::NewGuid().ToString('N'); $last=$s.key }
        if ([IO.File]::Exists($request)) {
            $f=New-Object IO.FileInfo($request)
            if ($f.Length -gt 512 -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'invalid request' }
            $raw=[IO.File]::ReadAllText($request)
            [IO.File]::Delete($request)
            if ($raw -cmatch '^([a-f0-9]{32}) ([a-f0-9]{32}) ([0-9]{13}) (open|back|dismiss|pick[0-5])$') {
                $id=$Matches[1]; $expected=$Matches[2]; $age=(NowMs)-[long]$Matches[3]; $action=$Matches[4]
                $reply=@{id=$id;result='rejected'}
                if ($watch -and $ticket -ceq $expected -and $age -ge -2000 -and $age -lt 4500) {
                    $again=GetSnapshot
                    if ($again.key -ceq $s.key -and !$ide.HasExited) {
                        $ticket=[guid]::NewGuid().ToString('N')
                        try {
                            RunChoice $again $action
                            Start-Sleep -Milliseconds 360
                            $s=GetSnapshot
                            $reply.result=if ($s.key -cne $last) {'changed'} else {'unconfirmed'}
                            $last=$s.key
                        } catch { $reply.result='unconfirmed' }
                    }
                }
            }
        }
        $kind=$s.key.Split(':')[0]
        Publish $file @{v=1;session=$session;pid=$ide.Id;at=(NowMs);ticket=$ticket;kind=$kind;view=$s.view;reply=$reply}
    } catch { }
    Start-Sleep -Milliseconds 750
}
foreach ($item in @($file,$request,$lease)) { try { [IO.File]::Delete($item) } catch { } }
