# -*- coding: utf-8 -*-
"""Local SP15 confirmation. The queue cannot supply paths or issue grants."""


def pick_signals(items, project, application, destination):
    import clr
    clr.AddReference("System.Drawing")
    from System.Drawing import Size
    from System.Windows.Forms import (Button, CheckBox, CheckedListBox, DialogResult, DockStyle,
                                      Form, FormStartPosition, Label, TextBox, MessageBox, MessageBoxButtons)
    form = Form()
    form.Text = u"CODESYS Anywhere · 仿真变量监视"
    form.StartPosition = FormStartPosition.CenterScreen
    form.MinimumSize = Size(580, 440)
    form.Size = Size(730, 570)
    header = Label()
    header.Dock = DockStyle.Top
    header.Height = 104
    header.UseMnemonic = False
    header.Text = (u"  应用  " + application + u"\r\n  工程  " + project +
                   u"\r\n  仅仿真，读取 10 秒，每 250 ms 一次。允许本机工作区保存所选变量值。" +
                   u"\r\n  工作区  " + destination + u"\r\n\r\n  搜索变量名或类型，最多勾选 8 个")
    search = TextBox()
    search.Dock = DockStyle.Top
    box = CheckedListBox()
    box.Dock = DockStyle.Fill
    box.CheckOnClick = True
    box.HorizontalScrollbar = True
    agent = CheckBox()
    agent.Text = u"交给 MCP / CLI 领取并返回所选变量统计（默认由 VS Code Watch 领取）"
    agent.Dock = DockStyle.Bottom
    agent.Height = 30
    button = Button()
    button.Dock = DockStyle.Bottom
    button.Height = 36
    button.Text = u"选择变量后开始只读采样"
    button.Enabled = False
    button.DialogResult = DialogResult.OK
    selected = set()
    shown = []
    refreshing = [False]

    def refresh(sender, args):
        term = search.Text.lower().strip()
        refreshing[0] = True
        box.BeginUpdate()
        try:
            box.Items.Clear()
            del shown[:]
            for item in items:
                label = item.name + "    " + item.kind
                if term in label.lower():
                    shown.append(item)
                    box.Items.Add(label, item.name in selected)
        finally:
            box.EndUpdate()
            refreshing[0] = False

    def changed(sender, args):
        if refreshing[0]:
            return
        name = shown[args.Index].name
        if str(args.NewValue) == "Checked":
            if len(selected) >= 8:
                args.NewValue = args.CurrentValue
                return
            selected.add(name)
        else:
            selected.discard(name)
        button.Enabled = bool(selected)
        button.Text = u"开始只读采样  (%d/8)" % len(selected)

    for control in (box, agent, button, search, header):
        form.Controls.Add(control)
    search.TextChanged += refresh
    box.ItemCheck += changed
    try:
        refresh(None, None)
        if form.ShowDialog() == DialogResult.OK:
            prompt = project + u"\n" + application + u"\n\n" + u"\n".join(sorted(selected))
            prompt += u"\n\n" + (u"MCP / CLI · 允许返回变量名、统计与变化时段" if agent.Checked else u"VS Code Watch")
            prompt += u"\n允许只读采样 10 秒并保存至工作区？\n" + destination
            if MessageBox.Show(prompt, form.Text, MessageBoxButtons.YesNo) == DialogResult.Yes:
                return [item for item in items if item.name in selected], bool(agent.Checked)
        return [], False
    finally:
        form.Dispose()
