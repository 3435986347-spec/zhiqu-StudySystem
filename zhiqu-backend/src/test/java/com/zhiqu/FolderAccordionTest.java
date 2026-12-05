package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百五十九轮：左侧文件夹那一行是纯粹的折叠开关（照 Claude 的项目列表）。
 */
class FolderAccordionTest {

    @Test
    @DisplayName("点文件夹行只切换展开/收起：已展开的再点一次收得起（不管是不是当前工作区），不切换工作区、不重画整段")
    void 行点击是折叠开关() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/folder-accordion-check.js"),
                Path.of("src/main/resources/static")));
    }

    @Test
    @DisplayName("箭头展开转 90°、对话区 0fr→1fr 过渡、收起时内容不可聚焦、减少动态效果时不过渡")
    void 箭头与过渡() throws Exception {
        String js = SourceText.stripComments(Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js")));
        String css = Files.readString(Path.of("src/main/resources/static/assets/zhiqu-ui.css"));
        String section = between(js, "function folderSectionHtml", "function wireChatSidebar");
        assertTrue(section.contains("icon('chevron-right')"), "文件夹行没有箭头");
        assertTrue(section.contains("zq-local-folder-chats-inner"), "对话区没有包一层，grid 0fr→1fr 折叠不了");
        assertTrue(css.contains(".zq-local-folder-chats{display:grid;grid-template-rows:0fr;"), "收起态不是 0fr");
        assertTrue(css.contains("transition:grid-template-rows"), "折叠没有过渡");
        assertTrue(css.contains(".zq-local-folder.is-open .zq-local-folder-chats{grid-template-rows:1fr;}"), "展开态不是 1fr");
        assertTrue(css.contains(".zq-local-folder-chats-inner{min-height:0;overflow:hidden;visibility:hidden;"),
                "收起时对话区还能被聚焦 / 点到");
        assertTrue(css.contains(".zq-local-folder.is-open .zq-local-folder-caret{transform:rotate(90deg);}"), "箭头展开时没有转 90°");
        assertTrue(css.contains("@media (prefers-reduced-motion:reduce){.zq-local-folder-chats,.zq-local-folder-caret{transition:none;}"),
                "减少动态效果时还在过渡");
    }

    private static String between(String text, String from, String to) {
        int a = text.indexOf(from);
        assertTrue(a >= 0, "找不到 " + from);
        int b = text.indexOf(to, a + from.length());
        assertTrue(b > a, "找不到 " + to);
        return text.substring(a, b);
    }
}
