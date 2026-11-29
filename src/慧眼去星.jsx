/*
 * 慧眼去星 for Photoshop
 * AI 星点去除工具 - Photoshop 集成脚本
 *
 * 作者：詹姆斯
 * 版本：1.1.5
 *
 * 支持: Windows / macOS
 */

// ============== 配置 ==============
var VERSION = "1.1.5";
var STRIDE = 256;   // 处理步长，由对话框中的「处理质量」决定
var DEVICE = "auto"; // 自动检测设备

// 平台检测与安装目录
var IS_WINDOWS = ($.os.indexOf("Windows") != -1);
var PATH_SEP = IS_WINDOWS ? "\\" : "/";
var EXEC_NAME = IS_WINDOWS ? "superstaroff.exe" : "superstaroff";

// 读取配置文件获取安装路径
function getInstallDir() {
    var configPaths = [
        // 优先从脚本同目录读取（安装器会把 superstaroff.config.json 复制到此处）
        File($.fileName).parent.fsName + PATH_SEP + "superstaroff.config.json",
        // 备选：64 位默认安装位置
        IS_WINDOWS
            ? "C:\\Program Files\\SuperStarOff\\superstaroff.config.json"
            : "/usr/local/SuperStarOff/superstaroff.config.json",
        // 再备选：32 位安装位置
        IS_WINDOWS
            ? "C:\\Program Files (x86)\\SuperStarOff\\superstaroff.config.json"
            : null
    ];

    for (var i = 0; i < configPaths.length; i++) {
        if (!configPaths[i]) continue;
        var configFile = new File(configPaths[i]);
        if (configFile.exists) {
            configFile.open("r");
            var content = configFile.read();
            configFile.close();

            // 简单解析 JSON
            var match = content.match(/"installDir"\s*:\s*"([^"]+)"/);
            if (match && match[1]) {
                return match[1].replace(/\\\\/g, "\\");
            }
        }
    }

    // 找不到配置文件时的默认值（64 位优先）
    return IS_WINDOWS
        ? "C:\\Program Files\\SuperStarOff"
        : "/usr/local/SuperStarOff";
}

var INSTALL_DIR = getInstallDir();
// ==================================

// 处理质量 → CLI 步长。步长越小，区块重叠越多、边缘越干净，耗时约按平方增长
var QUALITY_OPTIONS = [
    { label: "精细（最慢，接缝最少）", stride: 128 },
    { label: "平衡（推荐）",           stride: 256 },
    { label: "快速（约快一倍）",        stride: 384 }
];
var SETTINGS_ID  = "com.jameszhengyu.superstaroff.settings";
var SETTINGS_KEY = stringIDToTypeID("stride");

function loadSavedStride() {
    try {
        var desc = app.getCustomOptions(SETTINGS_ID);   // 从未保存过时会抛错
        return desc.getInteger(SETTINGS_KEY);
    } catch (e) {
        return 256;
    }
}

function saveStride(stride) {
    try {
        var desc = new ActionDescriptor();
        desc.putInteger(SETTINGS_KEY, stride);
        app.putCustomOptions(SETTINGS_ID, desc, true);   // true：PS 重启后仍保留
    } catch (e) { /* 保存失败不影响处理 */ }
}

function main() {
    try {
        // 检查文档
        if (app.documents.length == 0) {
            alert("请先在 Photoshop 中打开一张星空图片！");
            return;
        }

        var doc = app.activeDocument;
        var problem = checkBeforeProcessing(doc, doc.activeLayer);
        if (problem) {
            alert(problem);
            return;
        }

        // 显示对话框，返回所选步长；取消返回 0
        var stride = showDialog(doc, doc.activeLayer);
        if (stride) {
            STRIDE = stride;
            saveStride(stride);
            processImage();
        }

    } catch (e) {
        alert("错误:\n\n" + e.toString());
        $.writeln("Error: " + e.toString());
    }
}

// ── 处理前检查：有问题时返回给用户看的提示，没问题返回 null ──────────
function checkBeforeProcessing(doc, layer) {
    var execPath = INSTALL_DIR + PATH_SEP + EXEC_NAME;
    if (!new File(execPath).exists) {
        return "找不到慧眼去星核心程序：\n" + execPath + "\n\n请重新运行慧眼去星安装程序。";
    }

    if (doc.mode == DocumentMode.BITMAP || doc.mode == DocumentMode.INDEXEDCOLOR ||
        doc.mode == DocumentMode.DUOTONE || doc.mode == DocumentMode.MULTICHANNEL) {
        return "当前图像的颜色模式不支持处理。\n\n请先转为 RGB：图像 > 模式 > RGB 颜色。";
    }

    // 32 位图层复制到 16 位文档会触发 HDR 色调对话框，脚本无法跳过
    if (doc.bitsPerChannel == BitsPerChannelType.THIRTYTWO) {
        return "暂不支持 32 位图像。\n\n请先转为 16 位：图像 > 模式 > 16 位/通道。";
    }

    if (!layer.visible) {
        return "选中的图层「" + layer.name + "」处于隐藏状态。\n\n请先显示该图层，或选中星空照片所在的图层。";
    }

    if (layer.typename == "ArtLayer" &&
        layer.kind != LayerKind.NORMAL && layer.kind != LayerKind.SMARTOBJECT) {
        var what = (layer.kind == LayerKind.TEXT) ? "文字图层" : "调整图层或填充图层";
        return "选中的「" + layer.name + "」是" + what + "，没有可处理的星空像素。\n\n请在图层面板中选中星空照片所在的图层。";
    }

    return null;
}

// ── 对话框里展示的图像信息 ─────────────────────────────────────────
function describeDocument(doc) {
    var bits = (doc.bitsPerChannel == BitsPerChannelType.SIXTEEN) ? "16 位" : "8 位";
    var size = Math.round(doc.width.as("px")) + " × " + Math.round(doc.height.as("px"));
    var profile = rgbProfileOf(doc);
    return size + " · " + bits + (profile ? " · " + profile : "");
}

function showDialog(doc, layer) {
    // 创建对话框
    var dlg = new Window("dialog", "慧眼去星 v" + VERSION);
    dlg.preferredSize = [380, -1];   // 高度随内容自适应
    dlg.alignChildren = ["fill", "top"];
    dlg.spacing = 12;
    dlg.margins = 20;

    // 处理对象：让用户确认选中的是星空图层
    var targetPanel = dlg.add("panel", undefined, "将要处理");
    targetPanel.alignChildren = ["left", "top"];
    targetPanel.spacing = 6;
    targetPanel.margins = 15;
    var layerText = targetPanel.add("statictext", undefined, "图层：「" + layer.name + "」");
    layerText.graphics.font = ScriptUI.newFont("dialog", ScriptUI.FontStyle.BOLD, 12);
    targetPanel.add("statictext", undefined, describeDocument(doc));

    // 处理质量
    // 用单选按钮而非 dropdownlist：PS 2027 (macOS) 里下拉框弹出菜单会开一个
    // 嵌套事件循环（CComboBox::Click → CPopup::Popup），若它没有正常收起，
    // 之后的「开始处理」和整个处理流程都会跑在这个嵌套循环里，app.refresh()
    // 永不返回，PS 卡死只能强退（诊断报告见 2026-11-30 cpu_resource.diag）。
    // 单选按钮没有弹出层，三个选项也一眼可见。
    var qualityPanel = dlg.add("panel", undefined, "处理质量");
    qualityPanel.alignChildren = ["left", "top"];
    qualityPanel.spacing = 6;
    qualityPanel.margins = 15;
    var saved = loadSavedStride();
    var qualityRadios = [];
    var anyChecked = false;
    for (var q = 0; q < QUALITY_OPTIONS.length; q++) {
        var rb = qualityPanel.add("radiobutton", undefined, QUALITY_OPTIONS[q].label);
        rb.value = (QUALITY_OPTIONS[q].stride == saved);
        if (rb.value) anyChecked = true;
        qualityRadios.push(rb);
    }
    if (!anyChecked) qualityRadios[1].value = true;   // 默认「平衡」

    // 使用说明面板
    var helpPanel = dlg.add("panel", undefined, "使用说明");
    helpPanel.alignChildren = ["left", "top"];
    helpPanel.spacing = 8;
    helpPanel.margins = 15;

    helpPanel.add("statictext", undefined, "• 确认上方是要处理的图层，点击「开始处理」");
    helpPanel.add("statictext", undefined, "• AI 将自动分离星点与背景");
    helpPanel.add("statictext", undefined, "• 处理完成后生成「去星」与「星点」图层");
    helpPanel.add("statictext", undefined, "• 首次运行需加载模型，请耐心等待");

    dlg.add("panel", undefined, undefined, { borderStyle: "black" });

    // 提示信息
    var noteGroup = dlg.add("group");
    noteGroup.alignment = ["fill", "top"];
    var noteText = noteGroup.add("statictext", undefined, "提示：处理过程中请勿操作 Photoshop", { multiline: false });
    noteText.graphics.foregroundColor = noteText.graphics.newPen(noteText.graphics.PenType.SOLID_COLOR, [0.6, 0.6, 0.6], 1);

    dlg.add("panel", undefined, undefined, { borderStyle: "black" });

    // 教程链接
    var tutorialGroup = dlg.add("group");
    tutorialGroup.alignment = ["center", "top"];
    tutorialGroup.spacing = 8;

    tutorialGroup.add("statictext", undefined, "视频教程：");

    var linkButton = tutorialGroup.add("button", undefined, "詹姆斯 YouTube");
    linkButton.preferredSize = [140, 28];
    linkButton.onClick = function () {
        var url = "https://www.youtube.com/@JamesZhenYu";
        openURL(url);
    };

    // 按钮
    var btnGroup = dlg.add("group");
    btnGroup.alignment = ["center", "top"];
    btnGroup.spacing = 15;

    var okBtn = btnGroup.add("button", undefined, "开始处理", { name: "ok" });
    var cancelBtn = btnGroup.add("button", undefined, "取消", { name: "cancel" });
    okBtn.preferredSize = [120, 35];
    cancelBtn.preferredSize = [120, 35];

    // 版权信息
    var copyrightGroup = dlg.add("group");
    copyrightGroup.alignment = ["center", "bottom"];
    var copyrightText = copyrightGroup.add("statictext", undefined, "© 2025 詹姆斯·于震 版权所有");
    copyrightText.graphics.foregroundColor = copyrightText.graphics.newPen(copyrightText.graphics.PenType.SOLID_COLOR, [0.5, 0.5, 0.5], 1);

    // 在对话框仍存活时读出所选步长；任何情况下都不让选中状态异常抛错
    var chosenStride = 0;
    okBtn.onClick = function () {
        chosenStride = 256;
        for (var i = 0; i < qualityRadios.length; i++) {
            if (qualityRadios[i].value) chosenStride = QUALITY_OPTIONS[i].stride;
        }
        dlg.close(1);
    };

    var result = dlg.show();
    if (result == 2) return 0;              // 取消 / Esc
    if (result != 1 || !chosenStride) {
        // 不是经由「开始处理」或「取消」关闭的（例如被系统或其他程序强行收起）。
        // 此时 PS 可能仍处于异常的模态状态，不要继续导出和启动处理。
        alert("慧眼去星对话框未正常关闭，本次没有开始处理。\n\n"
            + "如果 Photoshop 菜单变灰或无响应，请保存工作后重启 Photoshop 再试。");
        return 0;
    }
    return chosenStride;
}

function openURL(url) {
    // 跨平台打开 URL
    if (IS_WINDOWS) {
        system('start "" "' + url + '"');
    } else {
        system('open "' + url + '"');
    }
}

function processImage() {
    var doc = app.activeDocument;
    var activeLayer = doc.activeLayer;

    app.displayDialogs = DialogModes.NO;

    try {
        // 获取临时目录路径
        var tempDirPath = Folder.temp.fsName + PATH_SEP + "SuperStarOff" + PATH_SEP;
        var tempFolder = new Folder(tempDirPath);
        if (!tempFolder.exists) {
            tempFolder.create();
        }

        // 生成文件名
        var timestamp = new Date().getTime();
        var inputFile  = tempDirPath + "input_"    + timestamp + ".tif";
        var outputFile = tempDirPath + "output_"   + timestamp + ".tif";
        var starsFile  = tempDirPath + "stars_"    + timestamp + ".tif";
        var logFile    = tempDirPath + "log_"      + timestamp + ".txt";
        var progressFile = tempDirPath + "progress_" + timestamp + ".json";
        var cancelFile   = progressFile + ".cancel";

        $.writeln("=== 慧眼去星 v" + VERSION + " 开始处理 ===");
        $.writeln("平台: " + (IS_WINDOWS ? "Windows" : "macOS"));
        $.writeln("输入: " + inputFile);
        $.writeln("输出: " + outputFile);

        // 步骤1: 导出图层
        exportLayer(doc, activeLayer, inputFile);

        // 步骤2: 核心程序已在 checkBeforeProcessing 中确认存在
        var execPath = INSTALL_DIR + PATH_SEP + EXEC_NAME;

        // 步骤3: 后台启动 CLI，JSX 轮询进度文件
        launchBackground(execPath, inputFile, outputFile, starsFile, logFile, progressFile, tempDirPath, timestamp);

        // 步骤4: 显示进度窗口并等待完成
        var status = waitForCompletion(progressFile, cancelFile, outputFile, logFile);

        if (status === "cancelled") {
            // 清理临时文件
            cleanupTempFiles([inputFile, outputFile, starsFile, logFile, progressFile, cancelFile]);
            app.displayDialogs = DialogModes.ALL;
            alert("已取消处理。");
            return;
        }

        // 步骤5: 检查输出文件
        var outputFileObj = new File(outputFile);
        if (!outputFileObj.exists || !new File(starsFile).exists) {
            var errorDetails = readLogTail(logFile, 30);
            app.displayDialogs = DialogModes.ALL;
            alert("处理失败，未生成输出文件\n\n" +
                "错误详情:\n" + errorDetails + "\n\n" +
                "完整日志位置:\n" + logFile);
            throw new Error("处理失败");
        }

        // 步骤6: 导入结果图层，放在原图层正上方
        // 星点图由 CLI 直接算出（原图 - 去星图），不再用「差值 + 盖印可见图层」
        // 在 PS 里合成——盖印会把文档中其他可见图层一并混进星点图层。
        // 包进 suspendHistory：历史记录面板只多一步「慧眼去星」，一次撤销即可还原
        IMPORT_JOB = { doc: doc, sourceLayer: activeLayer,
                       outputFile: outputFile, starsFile: starsFile, error: null };
        doc.suspendHistory("慧眼去星", "buildResultLayers()");
        if (IMPORT_JOB.error) throw IMPORT_JOB.error;

        // 清理临时文件
        cleanupTempFiles([inputFile, outputFile, starsFile, logFile, progressFile, cancelFile]);

        app.displayDialogs = DialogModes.ALL;
        alert("处理完成！\n\n" +
            "已创建图层：\n" +
            "  • 去星 - 去除星点后的图像\n" +
            "  • 星点 - 提取的星点（已隐藏）\n\n" +
            "詹姆斯祝你晴空万里！Clear Skies!");

    } catch (e) {
        app.displayDialogs = DialogModes.ALL;
        throw e;
    }
}

// ── 后台启动 CLI ──────────────────────────────────────────────
function launchBackground(execPath, inputFile, outputFile, starsFile, logFile, progressFile, tempDir, ts) {
    var args = '"' + inputFile + '" "' + outputFile + '"'
             + ' --stars-output "' + starsFile + '"'
             + ' --stride ' + STRIDE
             + ' --device ' + DEVICE
             + ' --progress-file "' + progressFile + '"';

    if (IS_WINDOWS) {
        // 写一个 bat，用 start /B 在后台运行（system() 立即返回）
        var batFile = tempDir + "run_" + ts + ".bat";
        var bat = '@echo off\r\n'
                + 'chcp 65001 >nul 2>&1\r\n'
                + 'start "" /B cmd /c ""' + execPath + '" ' + args + ' > "' + logFile + '" 2>&1"\r\n';

        var bf = new File(batFile);
        bf.encoding = "UTF-8";
        bf.open("w");
        bf.write('\uFEFF' + bat);  // UTF-8 BOM：让 cmd.exe 正确解析中文路径
        bf.close();

        system('cmd /c "' + batFile + '"');
        $.sleep(200);
        bf.remove();
    } else {
        // macOS: 先从 JSX 直接写日志头（确保日志文件始终存在，方便诊断）
        var lf = new File(logFile);
        lf.encoding = "UTF-8";
        lf.open("w");
        lf.write("=== SuperStarOff v" + VERSION + " ===\n"
               + "启动时间: " + new Date().toString() + "\n"
               + "exec: " + execPath + "\n"
               + "等待 CLI 进程...\n");
        lf.close();

        // 用 osascript do shell script 后台启动 CLI
        // 比 system('bash script &') 更可靠：专为 macOS 应用调用 shell 命令设计
        var shellCmd = 'nohup "' + execPath + '" ' + args
                     + ' >> "' + logFile + '" 2>&1 &';
        // 对 AppleScript 字符串转义双引号（单引号保护外层不受 system() shell 干扰）
        var escapedCmd = shellCmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        system("osascript -e 'do shell script \"" + escapedCmd + "\"'");
        $.sleep(500);
    }
}

// ── 进度轮询窗口（返回 "done" / "cancelled"，失败时 throw）─────
function waitForCompletion(progressFile, cancelFile, outputFile, logFile) {
    // ── 构建进度窗口 ──
    var win = new Window("palette", "慧眼去星 v" + VERSION + "  •  正在处理");
    win.orientation   = "column";
    win.alignChildren = ["fill", "top"];
    win.spacing       = 10;
    win.margins       = [20, 18, 20, 18];
    win.preferredSize = [400, 220];

    var phaseText = win.add("statictext", undefined, "正在启动 AI 引擎...");
    phaseText.graphics.font = ScriptUI.newFont("dialog", ScriptUI.FontStyle.BOLD, 13);

    var bar = win.add("progressbar", undefined, 0, 100);
    bar.preferredSize = [360, 14];

    var infoGroup = win.add("group");
    infoGroup.orientation   = "row";
    infoGroup.alignment     = ["fill", "top"];
    infoGroup.alignChildren = ["fill", "center"];
    infoGroup.spacing       = 0;

    // ScriptUI 中 statictext 的宽度在创建时由初始文本决定，此后不随内容增长。
    // tileText 初始为短文本、timeText 初始为空串，运行时更新成
    // 「区块 266 / 324」「剩余 45 秒」会被截断甚至几乎不可见，故显式预留宽度。
    var tileText = infoGroup.add("statictext", undefined, "正在准备...");
    tileText.preferredSize = [200, -1];
    tileText.alignment = ["left", "center"];

    var timeText = infoGroup.add("statictext", undefined, "");
    timeText.preferredSize = [150, -1];
    timeText.alignment = ["right", "center"];

    var sep = win.add("panel", undefined, undefined);
    sep.alignment = ["fill", "top"];

    var btnGroup = win.add("group");
    btnGroup.alignment = ["center", "top"];
    var cancelBtn = btnGroup.add("button", undefined, "取消");
    cancelBtn.preferredSize = [110, 30];

    // 取消：写 cancel 文件，CLI 检测后退出
    var cancelled = false;
    cancelBtn.onClick = function () {
        requestCancel(cancelFile);
        cancelled    = true;
        phaseText.text = "正在取消，请稍候...";
        cancelBtn.enabled = false;
        win.update();
    };

    // 重绘进度窗口并让出事件循环（取消按钮靠 app.refresh() 才收得到点击）。
    // 先 win.update()：只重绘本窗口、不进 PS 事件循环，即便随后的
    // app.refresh() 卡住，用户也至少能看到最新阶段。
    function pump() {
        try { win.update(); } catch (e) { /* 窗口已关闭 */ }
        app.refresh();
    }

    win.show();
    win.update();

    // ── 轮询参数 ──
    var STARTUP_TIMEOUT = 90000;    // 90 秒内必须出现进度文件
    // 进度文件内容长时间不变即视为卡住。冷启动加载模型约 45 秒、
    // 大图保存约 20 秒，处理阶段每批区块都会更新，5 分钟足够宽松
    var STALL_TIMEOUT   = 300000;
    var POLL_INTERVAL   = 350;      // ms

    var startTime           = new Date().getTime();
    var lastRaw             = null;
    var lastChangeTime      = startTime;
    var processingStartTime = null;
    var done  = false;
    var error = null;

    while (!done) {
        $.sleep(POLL_INTERVAL);
        pump();

        if (cancelled) {
            // 等待 CLI 确认：phase=error 表示已取消，phase=done 表示已完成
            // 若 CLI 在取消信号到达前已写出 done，则视为成功，不能删除输出文件
            var cancelWait = new Date().getTime();
            while (new Date().getTime() - cancelWait < 15000) {
                $.sleep(400);
                pump();
                var cp = readProgress(progressFile);
                if (cp !== null && cp.phase === "error") break;
                if (cp !== null && cp.phase === "done") {
                    // CLI 已成功完成，取消信号来得太晚——当作正常完成
                    cancelled = false;
                    done = true;
                    break;
                }
            }
            break;
        }

        var p = readProgress(progressFile);

        if (p === null) {
            var startupFailure = detectCliStartupFailure(logFile);
            if (startupFailure) {
                error = "CLI 启动失败\n\n"
                      + "=== CLI 日志 ===\n" + startupFailure
                      + "\n\n日志文件: " + logFile;
                done = true;
                continue;
            }
            if (new Date().getTime() - startTime > STARTUP_TIMEOUT) {
                var logContent = readLogTail(logFile, 40);
                error = "启动超时（90 秒内未收到进度信息）\n\n"
                      + "=== CLI 日志 ===\n" + logContent
                      + "\n\n日志文件: " + logFile;
                done = true;
            }
            continue;
        }

        var now = new Date().getTime();
        if (p.raw !== lastRaw) {
            lastRaw = p.raw;
            lastChangeTime = now;
        } else if (p.phase !== "done" && p.phase !== "error" &&
                   now - lastChangeTime > STALL_TIMEOUT) {
            requestCancel(cancelFile);   // 让仍在运行的 CLI 退出
            error = "处理无响应（" + Math.round(STALL_TIMEOUT / 60000) + " 分钟内进度没有变化，"
                  + "停在「" + p.phase + "」阶段）\n\n"
                  + "=== CLI 日志 ===\n" + readLogTail(logFile, 40)
                  + "\n\n日志文件: " + logFile;
            done = true;
            continue;
        }

        // 映射阶段 → 进度条百分比
        var pct = 0;
        if (p.phase === "loading") {
            pct = 3;
            phaseText.text = "正在加载 AI 模型（首次运行约需 1 分钟）...";
            tileText.text  = "模型解密中...";
            timeText.text  = "";
        } else if (p.phase === "loaded") {
            pct = 8;
            phaseText.text = "模型加载完成，开始处理...";
            tileText.text  = "即将开始分块处理";
            timeText.text  = "";
        } else if (p.phase === "processing") {
            if (!processingStartTime && p.current > 0) {
                processingStartTime = new Date().getTime();
            }
            var ratio = p.total > 0 ? p.current / p.total : 0;
            pct = Math.round(10 + ratio * 84);   // 10% ~ 94%
            phaseText.text = "✦  正在分析星点...";
            tileText.text  = "区块 " + p.current + " / " + p.total;

            if (p.current > 2 && processingStartTime) {
                var elapsed = (new Date().getTime() - processingStartTime) / 1000;
                var rate    = p.current / elapsed;
                var remain  = Math.round((p.total - p.current) / rate);
                timeText.text = formatTime(remain);
            } else {
                timeText.text = "";
            }
        } else if (p.phase === "saving") {
            pct = 96;
            phaseText.text = "正在保存图像...";
            tileText.text  = "即将完成";
            timeText.text  = "";
        } else if (p.phase === "done") {
            pct  = 100;
            done = true;
            phaseText.text = "处理完成！";
            tileText.text  = "";
            timeText.text  = "";
        } else if (p.phase === "error") {
            error = p.message || "未知错误";
            done  = true;
        }

        bar.value = pct;
        win.update();
    }

    win.close();

    if (cancelled) return "cancelled";
    if (error)     throw new Error(error);
    return "done";
}

// ── 写 cancel 文件，CLI 检测到后退出 ─────────────────────────────
function requestCancel(cancelFile) {
    try {
        var cf = new File(cancelFile);
        cf.open("w");
        cf.write("cancel");
        cf.close();
    } catch (e) { /* 写不了也不影响报错流程 */ }
}

// ── 读取进度文件（返回对象或 null）────────────────────────────
function readProgress(progressFile) {
    var pf = new File(progressFile);
    if (!pf.exists) return null;

    pf.open("r");
    var raw = pf.read();
    pf.close();
    if (!raw) return null;

    // 用正则解析简单 JSON（避免 ExtendScript 旧版不支持 JSON.parse）
    var phase   = matchStr(raw, "phase");
    var current = matchNum(raw, "current");
    var total   = matchNum(raw, "total");
    var message = matchStr(raw, "message");

    if (!phase) return null;
    return { phase: phase, raw: raw, current: current || 0,
             total: total || 100, message: message };
}

function matchStr(s, key) {
    var m = s.match(new RegExp('"' + key + '"\\s*:\\s*"([^"]*)"'));
    return m ? m[1] : null;
}

function matchNum(s, key) {
    var m = s.match(new RegExp('"' + key + '"\\s*:\\s*(\\d+)'));
    return m ? parseInt(m[1], 10) : null;
}

// ── 格式化剩余时间 ─────────────────────────────────────────────
function formatTime(secs) {
    if (secs <= 0)  return "";
    if (secs < 60)  return "约 " + secs + " 秒";
    var m = Math.floor(secs / 60);
    var s = secs % 60;
    return "约 " + m + " 分 " + (s > 0 ? s + " 秒" : "");
}

// ── 读日志末尾 N 行 ────────────────────────────────────────────
function readLogTail(logFile, n) {
    var lf = new File(logFile);
    if (!lf.exists) return "未找到日志文件";
    lf.open("r");
    var content = lf.read();
    lf.close();
    var lines = content.split("\n");
    return lines.slice(Math.max(0, lines.length - n)).join("\n");
}

function detectCliStartupFailure(logFile) {
    var tail = readLogTail(logFile, 80);
    if (!tail || tail === "未找到日志文件") return null;

    if (tail.indexOf("Traceback (most recent call last):") !== -1 ||
        tail.indexOf("ModuleNotFoundError:") !== -1 ||
        tail.indexOf("ImportError:") !== -1 ||
        tail.indexOf("[PYI-") !== -1 ||
        tail.indexOf("Failed to execute script") !== -1) {
        return tail;
    }

    return null;
}

// ── 清理临时文件 ───────────────────────────────────────────────
function cleanupTempFiles(paths) {
    for (var i = 0; i < paths.length; i++) {
        try {
            var f = new File(paths[i]);
            if (f.exists) f.remove();
        } catch (e) { /* 忽略清理错误 */ }
    }
}

// ── 由 suspendHistory 调用：导入去星与星点图层 ──────────────────────
// suspendHistory 只接受一段在全局作用域执行的代码字符串，故经全局变量传参；
// 其中抛出的异常会被 PS 吞掉，因此在这里捕获后交回调用方
var IMPORT_JOB = null;

function buildResultLayers() {
    var job = IMPORT_JOB;
    try {
        var starlessLayer = importResultLayer(job.doc, job.outputFile, job.sourceLayer, "去星");
        var starsLayer    = importResultLayer(job.doc, job.starsFile, starlessLayer, "星点");
        starsLayer.blendMode = BlendMode.LINEARDODGE;
        starsLayer.visible = false;
        job.doc.activeLayer = starlessLayer;
    } catch (e) {
        job.error = e;
    }
}

// ── 打开结果文件，作为新图层放到 aboveLayer 正上方 ────────────────
function importResultLayer(doc, filePath, aboveLayer, name) {
    var resultDoc = app.open(new File(filePath));
    app.activeDocument = resultDoc;
    resultDoc.activeLayer.duplicate(doc, ElementPlacement.PLACEATBEGINNING);
    resultDoc.close(SaveOptions.DONOTSAVECHANGES);

    app.activeDocument = doc;
    var layer = doc.activeLayer;   // 跨文档复制后，新图层即目标文档的当前图层
    layer.move(aboveLayer, ElementPlacement.PLACEBEFORE);
    layer.name = name;
    return layer;
}

// ── 原图的 RGB 配置文件名；非 RGB 或未做色彩管理时返回 undefined ──────
function rgbProfileOf(doc) {
    if (doc.mode != DocumentMode.RGB) return undefined;
    try {
        return doc.colorProfileName;   // 「不对此文档进行色彩管理」时会抛错
    } catch (e) {
        return undefined;
    }
}

function exportLayer(doc, layer, filePath) {
    app.activeDocument = doc;

    // 必须显式传入位深与配置文件：documents.add 默认建 8 位、工作空间配置
    // 文件的文档，16 位原图会被降成 8 位，非 sRGB 原图会多经历两次色彩转换。
    // 32 位文档已在 checkBeforeProcessing 中拦截。
    var profile = rgbProfileOf(doc);
    var tempDoc = profile
        ? app.documents.add(doc.width, doc.height, doc.resolution, "Temp",
              NewDocumentMode.RGB, DocumentFill.TRANSPARENT,
              doc.pixelAspectRatio, doc.bitsPerChannel, profile)
        : app.documents.add(doc.width, doc.height, doc.resolution, "Temp",
              NewDocumentMode.RGB, DocumentFill.TRANSPARENT,
              doc.pixelAspectRatio, doc.bitsPerChannel);

    app.activeDocument = doc;
    layer.duplicate(tempDoc, ElementPlacement.INSIDE);

    app.activeDocument = tempDoc;
    tempDoc.flatten();

    var tiffFile = new File(filePath);
    var tiffOptions = new TiffSaveOptions();
    tiffOptions.byteOrder = ByteOrder.IBM;
    tiffOptions.embedColorProfile = true;
    tiffOptions.imageCompression = TIFFEncoding.NONE;
    tiffOptions.layers = false;

    tempDoc.saveAs(tiffFile, tiffOptions, true);
    tempDoc.close(SaveOptions.DONOTSAVECHANGES);

    app.activeDocument = doc;
    $.writeln("导出完成: " + filePath);
}

// 运行主函数
main();
