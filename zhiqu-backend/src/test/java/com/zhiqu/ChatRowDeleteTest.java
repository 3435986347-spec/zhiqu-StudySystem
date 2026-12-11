package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百三十九轮：左侧每一行对话悬停出三个点、菜单里能删（文件夹里的那些原来什么都没有），只聊天有自己的入口，
 * 只聊天时输入框上方的文件夹收起来、也不走代码模式。
 */
class ChatRowDeleteTest {
    @Test
    @DisplayName("本机CLI记录可删除：取消和失败保留、成功只移除目标、运行中保护")
    void 本机聊天删除行为() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/local-session-delete-check.js"),
                Path.of("src/main/resources/static/assets/pages/ai-assistant.js")), "本机聊天删除行为不符");
    }

    private static String between(String text, String from, String to) {
        int a = text.indexOf(from);
        int b = a < 0 ? -1 : text.indexOf(to, a + from.length());
        assertTrue(a >= 0 && b > a, "找不到 " + from);
        return text.substring(a, b);
    }

    @Test
    @DisplayName("只聊天和文件夹里的对话都悬停出三个点，删除的确认框说不可恢复")
    void 行里的删除() throws Exception {
        String js = SourceText.stripComments(Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js")));
        String css = Files.readString(Path.of("src/main/resources/static/assets/zhiqu-ui.css"));
        assertTrue(between(js, "function chatRowHtml", "function renderChatSidebar").contains("data-chat-more"),
                "只聊天的一行没有三个点");
        String folders = between(js, "function folderSectionHtml", "function wireChatSidebar");
        assertTrue(folders.contains("chatRowHtml(") || (folders.contains("zq-chat-row") && folders.contains("data-chat-more")),
                "文件夹里的对话和只聊天不是同一种行，悬停没有三个点");
        assertTrue(between(js, "async function deleteChatNotebook", "async function loadLocalChats").contains("删除后不可恢复"),
                "确认框没有说删除后不可恢复");
        assertTrue(between(js, "function wireChatSidebar", "function openChatNotebook").contains("deleteChatNotebook("),
                "三个点的菜单里没有删除");
        assertTrue(css.contains(".zq-chat-row-nested{"), "文件夹里的对话没有缩进成同一种行");
        assertTrue(css.contains(".zq-local-folder-chats-inner>.zq-chat-row-nested:first-child{margin-top:4px;}"),
                "文件夹下面第一条对话的悬停底贴着文件夹那一行");
        assertTrue(between(js, "function listedFolderSession", "function sessionNotebook").contains("notebooksLoaded"),
                "删掉的对话会因为本机还留着记录又出现在文件夹下面");
        assertTrue(between(js, "async function loadAiNotebooks", "function currentChatTitle").contains("loadLocalChats()"),
                "对话列表回来之后没有重排文件夹，文件夹里应用自己的对话要再点一下才出现");
    }

    @Test
    @DisplayName("只聊天：左侧加号和文件夹菜单里都能开，开着时文件夹收起、不走代码模式")
    void 只聊天入口() throws Exception {
        String js = SourceText.stripComments(Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js")));
        String css = Files.readString(Path.of("src/main/resources/static/assets/zhiqu-ui.css"));
        assertTrue(js.contains("function startChatOnly"), "没有只聊天的入口");
        assertTrue(between(js, "function renderChatSidebar", "function folderSectionHtml").contains("data-chat-only-new"),
                "左侧「只聊天」那一行没有加号");
        assertTrue(between(js, "function toggleProjectMenu", "async function refreshDesktopFolders").contains("data-ws-chat-only"),
                "输入框上方文件夹的菜单里没有只聊天");
        assertTrue(between(js, "function codeModeOn", "\n}").contains("state.chatOnly"),
                "只聊天时发出去仍走文件夹里的代码模式");
        assertTrue(between(js, "if (!codeCommand && state.freshChat)", "var desktopTurn").contains("!state.chatOnly"),
                "只聊天的第一句仍被归到文件夹");
        assertTrue(js.contains("'data-chat-only'"), "只聊天时没有给输入区上方打标记");
        assertTrue(css.contains("#zq-ws-bar[data-chat-only=\"true\"],#zq-tier-pick[data-chat-only=\"true\"]{display:none;}"),
                "只聊天时输入框上方的文件夹没有收起来");
        assertTrue(!between(js, "function paintChatOnly", "\n}").contains("zq-effort"),
                "只聊天把思考档位也藏了（用户：只聊天也可以开思考档位）");
        // 第二百五十九轮改过理由：原来钉的是「只聊天时点文件夹是回到文件夹、不是收起」（var already = !state.chatOnly）。
        // 用户要的是纯粹的折叠开关 —— 点一下展开、再点一下收起，和是不是只聊天、是不是当前工作区都无关。
        String folderClick = between(js, "function wireLocalChats", "function localChatLabel");
        assertTrue(folderClick.contains("toggleFolderOpen("), "点文件夹那一行没有走折叠开关");
        assertTrue(!folderClick.contains("selectFolder("), "点文件夹那一行还在切换工作区");
    }

    @Test
    @DisplayName("命令行留下的记录也能改名：不再说「这段标题记在文件夹里」")
    void 命令行记录改名() throws Exception {
        String js = SourceText.stripComments(Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js")));
        assertTrue(!js.contains("这段标题记在文件夹里"), "命令行留下的记录还是改不了名");
        assertTrue(between(js, "function beginTitleEdit", "function renameNotebook").contains("rememberLocalTitle("),
                "改的名字没有记下来");
        assertTrue(between(js, "function sessionLabel", "\n}").contains("localTitles()"),
                "左侧不用改过的名字");
        assertTrue(between(js, "function folderSectionHtml", "function wireChatSidebar").contains("data-local-more"),
                "命令行留下的记录没有三个点");
    }

    @Test
    @DisplayName("产物只挂在生成它的对话里：切到别的对话、命令行记录时不带上一段的文件")
    void 产物不串对话() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/turn-files-scope-check.js"),
                Path.of("src/main/resources/static/assets/pages/ai-assistant.js")),
                "上一段对话的文件挂到了别的对话上");
    }

    @Test
    @DisplayName("空白对话和本机记录不读默认对话，切到本机记录时上一段的计划收起来")
    void 会话不串默认对话() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/session-scope-check.js"),
                Path.of("src/main/resources/static/assets/pages/ai-assistant.js")),
                "空白对话或本机记录读进了默认对话，或计划留在了别的会话上");
    }
}
