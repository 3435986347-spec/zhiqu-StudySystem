package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百五十四轮：只聊天按账号同步，带文件夹的对话按设备隔离。
 *
 * <p>用户 2026-12-05：同一账号在另一台电脑上，左侧会列出第一台电脑的文件夹和里面的对话。定下来的是
 * 「只聊天都能看到，带文件夹的按设备隔离」—— 文件夹本来就是这台电脑上的东西，不能跟着账号跑到别的电脑上。
 *
 * <p>行为判据直接跑发布版 {@code assets/pages/ai-assistant.js}（{@code folder-device-scope-check.js}），
 * 这里另外钉住服务端和页面接线：迁移列、创建/补记文件夹时带上设备号、列表返回它、侧栏与启动选中都过同一个判据。
 */
class FolderDeviceScopeTest {

    private static String between(String text, String from, String to) {
        int a = text.indexOf(from);
        int b = a < 0 ? a : text.indexOf(to, a + from.length());
        assertTrue(a >= 0 && b > a, "找不到 " + from + " … " + to);
        return text.substring(a, b);
    }

    private static String page() throws Exception {
        return SourceText.stripComments(Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js")));
    }

    @Test
    @DisplayName("行为：文件夹对话按设备隔离，只聊天仍全设备可见，启动不自动打开别的设备的文件夹对话")
    void 设备隔离行为() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/folder-device-scope-check.js"),
                        Path.of("src/main/resources/static/assets/pages/ai-assistant.js")),
                "文件夹对话没有按设备隔离，或者把只聊天也一起挡了");
    }

    @Test
    @DisplayName("数据库与接口：文件夹对话多一列设备号，创建和补记文件夹时存下来，列表原样返回")
    void 后端带上设备号() throws Exception {
        String migration = Files.readString(Path.of("src/main/resources/db/migration/V52__ai_notebook_device.sql"));
        assertTrue(migration.contains("ADD COLUMN device_id VARCHAR(64)"), "迁移里没有给 ai_notebook 加设备号");
        assertFalse(migration.contains("NOT NULL"), "设备号不能是必填：旧数据和只聊天都没有");

        String entity = Files.readString(Path.of("src/main/java/com/zhiqu/entity/AiNotebook.java"));
        assertTrue(entity.contains("private String deviceId;"), "实体里没有设备号");

        String service = SourceText.stripComments(Files.readString(
                Path.of("src/main/java/com/zhiqu/service/impl/AiWorkspaceServiceImpl.java")));
        String create = between(service, "public Map<String, Object> createNotebook", "@Override");
        assertTrue(create.contains("normalizeDeviceId(body.get(\"deviceId\"))"), "创建文件夹对话时没有存设备号");
        String update = between(service, "public Map<String, Object> updateNotebook", "public boolean renameNotebookIfUnchanged");
        assertTrue(update.contains("AiNotebook::getDeviceId"), "空白对话补记文件夹时没有存设备号");
        String row = between(service, "private Map<String, Object> notebookRow", "private Map<String, Object> sourceRow");
        assertTrue(row.contains("row.put(\"deviceId\""), "列表不把设备号交给页面，页面就分不出是哪台设备建的");
    }

    @Test
    @DisplayName("以前跑过、但外壳没在「选文件夹」里授权过的文件夹：加号和发送都先让选一次，不先建对话")
    void 历史文件夹先重新授权() throws Exception {
        String js = page();
        String runnable = between(js, "function folderRunnable", "function promptAuthorizeFolder");
        assertTrue(runnable.contains("action: 'read'"), "没有探测这个文件夹能不能跑（外壳只对「选文件夹」里选过的放行 read）");
        assertTrue(runnable.contains("runnableFolders[key]"), "探测结果没有记住，每点一次都重新探");
        assertTrue(runnable.contains("认不出的请求"), "旧外壳不认 read 时会被误当成没授权");

        String prompt = between(js, "function promptAuthorizeFolder", "function folderDrafts");
        assertTrue(prompt.contains("pickProjectFolder("), "没有弹系统的「选文件夹」框");
        assertTrue(prompt.contains("markFolderRunnable"), "选回来之后没有记成这台电脑授权过");

        String prepare = between(js, "async function prepareFolderChat", "function startChatOnly");
        assertTrue(prepare.contains("await folderRunnable(folder)") && prepare.contains("promptAuthorizeFolder"),
                "左侧文件夹的加号没有先确认这个文件夹能跑");
        String start = between(js, "async function startFolderChat", "async function openNewFolderChat");
        assertTrue(start.contains("await folderRunnable(folder)"), "建文件夹对话之前没有确认这个文件夹能跑");

        String send = between(js, "async function sendAiMessage", "function queueStorageKey");
        int guard = send.indexOf("folderRunnable(turnFolder)");
        int desktop = send.indexOf("var desktopTurn =");
        assertTrue(guard >= 0 && desktop > guard,
                "发送前没有先确认文件夹能跑 —— 会先建对话、再在起本机一轮时被外壳拒掉");
        assertTrue(send.contains("state.sendEntering = false;\n    promptAuthorizeFolder(turnFolder);"),
                "被挡下来的发送没有把「发送中」收回来");
    }

    @Test
    @DisplayName("页面：侧栏和启动选中都过同一个可见性判据；只聊天不过滤；新建设备号只认这台设备")
    void 页面接线() throws Exception {
        String js = page();
        assertTrue(js.contains("function deviceId()"), "没有设备号");
        assertTrue(js.contains("var DEVICE_KEY = 'zq.device.id';"), "设备号没有存在这台设备的 localStorage 里");
        assertTrue(js.contains("function folderChatVisible(nb, folders)"), "没有「这台设备能不能看」的判据");
        String visible = between(js, "function folderChatVisible", "function folderDrafts");
        assertTrue(visible.contains("if (!nb || !nb.folderPath) return true;"), "只聊天也被按设备挡住了");
        assertTrue(visible.contains("nb.deviceId === mine"), "有设备号的文件夹对话没有按设备比");
        assertTrue(visible.contains("if (!listedFolder(folders || knownFolders(), nb.folderPath)) return false;"),
                "文件夹不在这台电脑的列表里时还显示文件夹对话（右侧加号会提示没授权）");

        String sidebar = between(js, "async function loadLocalChats", "async function rememberedFolders");
        assertTrue(sidebar.contains("folderChatVisible(nb, folders)"), "左侧文件夹还画别的设备的对话");
        String load = between(js, "async function loadAiNotebooks", "function currentChatTitle");
        assertTrue(load.contains("var visible = state.notebooks.filter(function (nb) { return folderChatVisible(nb); })"),
                "启动时没有过滤别的设备的文件夹对话（filter 的第二个参数是下标，必须包一层）");
        assertTrue(load.contains("selectedStillExists = visible.some"),
                "记住的那段是别的设备的文件夹对话时，启动仍会打开它");

        String create = between(js, "async function startFolderChat", "function startFreshChat");
        assertTrue(create.contains("deviceId: deviceId()"), "在文件夹里新开对话时没有带上设备号");
        String bind = between(js, "var bindFolder", "if ((state.pendingSources");
        assertTrue(bind.contains("deviceId: deviceId()"), "空白对话补记文件夹时没有带上设备号");

        String chatOnly = between(js, "function chatOnlyNotebooks", "function chatRowHtml");
        assertFalse(chatOnly.contains("folderChatVisible"), "只聊天列表被按设备过滤了（它要全设备同步）");
        assertTrue(chatOnly.contains("if (nb.folderPath) return false;"), "文件夹对话又混进只聊天列表了");

        String known = between(js, "function knownFolders()", "function wireLocalChats");
        assertTrue(known.contains("listedFolder(allowed, path)"),
                "左侧文件夹还会列出这台电脑没授权过的最近项目 —— 点开会说「还没在本机授权过」");
        assertTrue(known.contains("recentProjects().filter"), "最近项目没有先按外壳授权过的列表过滤");

        String boot = between(js, "async function bootAiAssistant", "var sourceUpload");
        assertTrue(boot.contains("workspaceLoad = loadWorkspace();"), "启动没有先开始拉工作区");
        assertTrue(boot.contains("Promise.all([loadAiNotebooks(), loadAiModelSelect(), workspaceLoad])"),
                "启动的并行结构被改坏了（工作区还是和原来一样并行，只是 Notebook 选中要等它）");
        assertTrue(load.contains("await workspaceLoad"), "选中之前没有等工作区，旧文件夹对话会先闪出来");
    }
}
