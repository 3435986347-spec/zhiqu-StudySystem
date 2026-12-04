package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百三十二轮：新对话不再弹窗问名字，标题能点开改，网页不列文件夹。
 */
class ChatOnlyRoundTest {
    @Test
    @DisplayName("新对话直接打开，标题可以点开改；网页侧栏不先去拉文件夹")
    void 新对话和标题() throws Exception {
        String js = SourceText.stripComments(Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js")));
        String html = Files.readString(Path.of("src/main/resources/static/ai-assistant.html"));
        String css = Files.readString(Path.of("src/main/resources/static/assets/zhiqu-ui.css"));
        String svc = SourceText.stripComments(Files.readString(Path.of("src/main/java/com/zhiqu/service/impl/AiServiceImpl.java")));
        assertFalse(js.contains("请填写名称"), "新对话还在让人先填名字");
        assertTrue(js.contains("function startFreshChat"), "没有直接打开新对话的入口");
        assertTrue(js.contains("function beginTitleEdit"), "标题不能点开修改");
        assertTrue(js.contains("/workspace/local-session"), "网页上点开文件夹里的对话没有去读原文");
        assertTrue(js.contains("action: 'sessions'") && js.contains("action: 'transcript'"), "桌面应用没有改走外壳读本机对话");
        assertTrue(js.contains("/workspace/remembered-folders"), "网页连着本机后端时也不去找以前开过的文件夹");
        assertTrue(Files.readString(Path.of("../deploy/desktop/windows-shell/LocalHistory.cs")).contains("app-sessions.json"),
                "Windows 外壳不读以前记下的文件夹");
        assertTrue(Files.readString(Path.of("../deploy/desktop/macos-shell/LocalAgent.swift")).contains("app-sessions.json"),
                "macOS 外壳不读以前记下的文件夹");
        assertTrue(js.contains("if (!inDesktop())"), "网页也会去列本机文件夹");
        String windows = Files.readString(Path.of("../deploy/desktop/windows-shell/LocalBridge.cs"));
        String windowsReader = Files.readString(Path.of("../deploy/desktop/windows-shell/LocalSessions.cs"));
        assertTrue(windows.contains("case \"sessions\"") && windows.contains("case \"transcript\""), "Windows 外壳不认本机会话");
        assertTrue(windowsReader.contains("LocalPath.Under") && windowsReader.contains("origin") , "Windows 读会话没有挡住文件夹外面的链接");
        String mac = Files.readString(Path.of("../deploy/desktop/macos-shell/PageView.swift"));
        String macReader = Files.readString(Path.of("../deploy/desktop/macos-shell/LocalAgent.swift"));
        assertTrue(mac.contains("case \"sessions\"") && mac.contains("case \"transcript\""), "macOS 外壳不认本机会话");
        assertTrue(macReader.contains("enum LocalSessions"), "macOS 没有和 Windows 同一份会话读取");
        assertTrue(html.contains("data-zq-open=\"1\""), "对话列表默认收着，打开页面看不到");
        assertTrue(html.contains("zq-chat-title"), "页头标题不是可点的");
        String pop = js.contains("function popMenu") ? "" : Files.readString(Path.of("src/main/resources/static/assets/zhiqu-api.js"));
        assertTrue(pop.contains("e.key !== 'Escape'"), "对话菜单按 Esc 关不掉");
        assertTrue(css.contains(".zq-chat-title:hover{color:var(--zq-text);background:var(--zq-sb-active-bg);}"),
                "标题悬停没有缓出的变色");
        assertTrue(css.contains(".zq-chat-row:hover,.zq-chat-row:focus-within{background:color-mix(in srgb, var(--zq-text) 5%, transparent);}"),
                "对话悬停底不是立刻出现的淡一层");
        assertTrue(css.contains(".zq-chat-row:hover .zq-chat-row-name,.zq-chat-row:focus-within .zq-chat-row-name,.zq-chat-row[aria-current=\"true\"] .zq-chat-row-name{color:var(--zq-text);}"),
                "对话名字悬停没有变色");
        assertTrue(css.contains(".zq-chat-row{display:flex;align-items:center;height:32px;border-radius:8px;}"),
                "对话行不是 32px、圆角 8px、悬停立刻到位");
        assertTrue(css.contains(".zq-chat-row[aria-current=\"true\"]{background:color-mix(in srgb, var(--zq-text) 10%, transparent);}"),
                "选中的对话底不是大约 10%");
        assertTrue(css.contains(".zq-chat-row-more:hover{background:transparent;"),
                "三个点悬停还在自己铺一块底");
        assertFalse(css.contains(".zq-send:active:not(.is-busy){transform:scale(.96);}"),
                "发送键按下还在缩小");
        assertTrue(css.contains(".zq-chat-row-more{flex:none;display:inline-flex;align-items:center;justify-content:center;"),
                "三个点没有落在悬停底的正中间");
        assertTrue(css.contains(".zq-file-card{display:flex;align-items:center;gap:12px;width:100%;padding:10px 12px;border:none;border-radius:12px;background:#F7F7F7;"),
                "文件卡片的底色不是 Claude 量到的浅灰");
        assertTrue(css.contains(".zq-file-badge[data-kind=\"ppt\"]{background:#F1E0D9;color:#8B350E;}")
                        && css.contains(".zq-file-badge[data-kind=\"doc\"]{background:#DCE7F3;color:#1D4E89;}"),
                "演示文稿和文档的图标底色没有照 Claude");
        assertTrue(css.contains(".zq-ai-attachment{position:relative;width:120px;height:120px;"),
                "输入框里的文件不是 120 像素的方块");
        assertTrue(css.contains(".zq-sent-file{position:relative;width:120px;height:120px;"),
                "发出去的文件不是靠在消息上的方块");
        assertTrue(js.contains("function openSentFile"), "发出去的文件点不开");
        assertTrue(Files.readString(Path.of("src/main/java/com/zhiqu/service/impl/AiServiceImpl.java")).contains("stampAttachments("),
                "发出去的文件没有记在那条消息上");
        assertTrue(svc.contains("maybeAutoTitle(userId, notebookId, config, limitedMessage,"),
                "第一句话之后没有去起标题");
        assertTrue(Files.readString(Path.of("src/main/java/com/zhiqu/service/ai/ChatTitle.java")).contains("不要复述原话"),
                "标题还是在复述用户的原话");
        assertTrue(js.contains("/auto-title"), "桌面这一轮结束前没有去请模型起标题");
        assertTrue(js.contains("function titleRollHtml"), "新标题不是从左到右滚出来的");
        assertTrue(css.contains(".zq-title-roll>span{"), "标题滚动没有进样式表");
        assertFalse(js.contains("function retitleIfProvisional"), "桌面还在用第一句话的前 20 个字当标题");
        assertTrue(svc.contains("writeContext.history().isEmpty() && !writeContext.historyFull()"),
                "被截空的历史也会被当成第一句话");
        assertFalse(js.contains("这段记录只供查看"), "文件夹里的记录还在说发送会另开一段只聊天");
        assertTrue(js.contains("data-folder-new"), "文件夹右边没有悬停才出现的新对话");
        assertTrue(js.contains("未命名聊天"), "文件夹里新开的对话不叫未命名聊天");
        assertTrue(css.contains(".zq-local-folder-add{"), "悬停加号没有样式");
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/folder-path-check.js"),
                Path.of("src/main/resources/static/assets/pages/ai-assistant.js")),
                "Windows 上同一文件夹的两种写法没有当成一个");
        int freshAt = js.indexOf("if (!codeCommand && state.freshChat)");
        int freshEnd = freshAt < 0 ? -1 : js.indexOf("else if (!codeCommand && state.notebookId", freshAt);
        assertTrue(freshAt >= 0 && freshEnd > freshAt, "找不到空白对话发出去的那段");
        String freshBranch = js.substring(freshAt, freshEnd);
        assertTrue(freshBranch.contains("startFolderChat("),
                "选中文件夹时，空白对话发出去仍建成只聊天");
        String workspace = SourceText.stripComments(Files.readString(
                Path.of("src/main/java/com/zhiqu/service/impl/AiWorkspaceServiceImpl.java")));
        int upd = workspace.indexOf("public Map<String, Object> updateNotebook");
        int updEnd = upd < 0 ? -1 : workspace.indexOf("public boolean renameNotebookIfUnchanged", upd);
        assertTrue(upd >= 0 && updEnd > upd, "找不到修改笔记本");
        assertTrue(workspace.substring(upd, updEnd).contains("setFolderPath"),
                "第一句补记文件夹时写不进笔记本");
        assertTrue(js.contains("folderPath: bindFolder"), "第一句没有把当前文件夹交给服务器");
    }
}
