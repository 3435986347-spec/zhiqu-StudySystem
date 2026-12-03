package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 界面打磨第 9 步（一）（第七十八轮，docs/ui-plan.md）：AI 助手的样子从内联挪进样式表。
 *
 * <p>原来 {@code ai-assistant.html} 38 处、{@code pages/ai-assistant.js} 83 处内联样式；字号 10 / 10.5 / 11 / 11.5 / 12.5px 五种混着用；
 * 代码工作区设置里按下的档位靠 JS 改背景、文件夹选择器靠 {@code onmouseenter} 改底色（还是没有 href 的 {@code <a>}，Tab 不到），文件树拿 📁 📄 当图标。
 * 各个数由 {@link InlineStyleRatchetTest} 按文件钉着；这里管 AI 助手自己：剩下的内联只能是数据、字号都是令牌、按下 / 悬停在样式表里。
 */
class AiLookTest {

    private static final Path STATIC = Path.of("src/main/resources/static");

    private static String css() throws IOException {
        return SourceText.stripComments(Files.readString(STATIC.resolve("assets/zhiqu-ui.css"), StandardCharsets.UTF_8));
    }

    @Test
    @DisplayName("页面没有内联样式；模块里不再写资料卡片的类型色，输入框仍按内容长高（style.height）")
    void 只剩数据() throws IOException {
        String html = Files.readString(STATIC.resolve("ai-assistant.html"), StandardCharsets.UTF_8).replaceAll("(?s)<!--.*?-->", "");
        assertFalse(html.contains("style="), "ai-assistant.html 又写了内联样式");
        String js = SourceText.pageModule("ai-assistant.js");
        assertTrue(js.length() > 50000, "ai-assistant.js 只读到 " + js.length() + " 字 —— 读错文件了？");
        Matcher inline = Pattern.compile("style=\\\\?\"([^\"]{0,40})").matcher(js);
        List<String> found = new ArrayList<>();
        while (inline.find()) found.add(inline.group(1));
        assertEquals(List.of(), found, "ai-assistant.js 又写了内联样式：" + found);
        Matcher write = Pattern.compile("\\.style\\.(\\w+)|cssText").matcher(js);
        List<String> writes = new ArrayList<>();
        while (write.find()) writes.add(write.group());
        assertFalse(writes.isEmpty(), "一处样式都不改了？判据在空转");
        assertEquals(writes.size(), (int) writes.stream().filter(".style.height"::equals).count(),
                "AI 助手又在 JS 里改样子了（只许输入框按内容长高）：" + writes);
    }

    @Test
    @DisplayName("AI 助手的规则里字号都是令牌（--zq-fs-2xs 是这一轮加的 11px：两侧面板的元信息、差异行）")
    void 字号都是令牌() throws IOException {
        String css = css();
        assertTrue(css.contains("--zq-fs-2xs: 11px;"), "没有 --zq-fs-2xs 这个令牌");
        Matcher rule = Pattern.compile("([^{}]*)\\{([^{}]*)\\}").matcher(css);
        Pattern ai = Pattern.compile("\\.zq-(?:ai-|src-|step|diff|ws-|wss-|fp-|nb|artifact|plan-|msg|chat-more|fill-page|composer|chip|send)|#zq-(?:chat|ws-|wss-|fp-|new-notebook|nb-desc)");
        int rules = 0;
        List<String> literal = new ArrayList<>();
        while (rule.find()) {
            String selector = rule.group(1).trim();
            if (!ai.matcher(selector).find()) continue;
            rules++;
            Matcher fs = Pattern.compile("font-size:\\s*[0-9.]+px").matcher(rule.group(2));
            if (fs.find()) literal.add(selector + " → " + fs.group());
        }
        assertTrue(rules >= 120, "只扫到 " + rules + " 条 AI 助手的规则 —— 扫空了？");
        assertEquals(List.of(), literal, "AI 助手的规则里又写死了字号");
    }

    @Test
    @DisplayName("工作区：当前这一档是 aria-checked、样子在样式表（第一百零五轮起在输入框下面，结构见 AiComposerTest）；页面里选文件夹的每一项是按钮、悬停的底色在样式表，用 ICONS 的 folder")
    void 工作区的按下和悬停() throws IOException {
        String js = SourceText.pageModule("ai-assistant.js");
        String menu = js.substring(js.indexOf("function toggleTierMenu("), js.indexOf("function chooseTier("));
        assertTrue(menu.contains("role=\"menuitemradio\"") && menu.contains("aria-checked=\""), "档位面板当前这一档不是 aria-checked 了：" + menu);
        assertFalse(js.contains("onmouseenter") || js.contains("onmouseleave"), "又在 JS 里画悬停");
        assertTrue(js.contains("document.createElement('button');\n          a.type = 'button';\n          a.className = 'zq-fp-item';"),
                "选文件夹的一项不是按钮了（原来是没有 href 的 <a>，键盘 Tab 不到）");
        assertTrue(js.contains("icon('folder') + '<span class=\"zq-fp-name\">'"), "选文件夹没用 ICONS 的 folder");
        String css = css();
        assertTrue(css.contains(".zq-tier-item[aria-checked=\"true\"]{background:var(--zq-tint);}"), "当前这一档在样式表里没有样子");
        assertTrue(css.contains(".zq-fp-item:hover{background:var(--zq-card-soft);}"), "选文件夹的悬停没有样子");
        assertTrue(css.contains(".zq-fp-bar .zq-btn-ghost:disabled{opacity:.4;"), "「上一层」到顶了不灰（原来靠 JS 改 opacity）");
        String ui = Files.readString(STATIC.resolve("assets/zhiqu-ui.js"), StandardCharsets.UTF_8);
        assertTrue(ui.contains("    'folder': '<path"), "ICONS 里没有 folder");
    }

    @Test
    @DisplayName("文件卡片：两列、名字在上、类型角标在左下，比例照 Content 的 165:120，悬停不改填色")
    void 资料卡片的类型不被盖住() throws IOException {
        String css = css();
        Matcher tile = Pattern.compile("\\n\\.zq-src-tile\\{([^}]*)\\}").matcher(css);
        assertTrue(tile.find(), "样式表里没有 .zq-src-tile");
        assertTrue(tile.group(1).contains("display:flex;flex-direction:column;aspect-ratio:11/8;"), "卡片不是 Content 那种比例：" + tile.group(1));
        assertFalse(tile.group(1).contains("overflow:hidden"), "卡片又 overflow:hidden 了 —— aspect-ratio 就成了定高，放不下的被裁掉");
        assertFalse(css.contains(".zq-src-tile:hover{"), "文件卡片悬停又改填色了");
        Matcher type = Pattern.compile("\\n\\.zq-src-type\\{([^}]*)\\}").matcher(css);
        assertTrue(type.find() && type.group(1).startsWith("flex:none;") && type.group(1).contains("margin-top:auto") && !type.group(1).contains("position:absolute"),
                "类型角标不在左下：" + (type.find() ? type.group(1) : ""));
        String html = Files.readString(STATIC.resolve("ai-assistant.html"), StandardCharsets.UTF_8);
        assertFalse(html.contains(">上传文件</button>"), "文件栏还留着「上传文件」");
        assertTrue(html.contains("id=\"zq-files-toggle\""), "页头没有打开文件按钮");
        assertTrue(css.contains(".zq-ai-side[data-zq-collapse=\"right\"]>.zq-cbtn,") && css.contains(".zq-ai-side[data-zq-collapse=\"right\"]>.zq-rail{display:none!important;}"),
                "右侧还留着收起按钮");
        assertTrue(css.contains(".zq-ai-side[data-zq-collapse=\"right\"]{") && css.contains("border-radius:16px;"), "文件栏不是圆角窗口");
    }

    @Test
    @DisplayName("消息的提示、资料的状态点：颜色看 data-state，在样式表里")
    void 颜色看数据() throws IOException {
        String js = SourceText.pageModule("ai-assistant.js");
        String css = css();
        for (String r : List.of(
                ".zq-msg-note[data-state=\"bad\"]{color:var(--zq-bad);}",
                ".zq-msg-note[data-state=\"warn\"]{color:var(--zq-warn);}",
                ".zq-src-dot[data-state=\"ok\"]{background:var(--zq-ok);}",
                ".zq-src-dot[data-state=\"bad\"]{background:var(--zq-bad);}",
                ".zq-nb[aria-current=\"true\"]{border-color:var(--zq-tint-strong);background:var(--zq-tint);}")) {
            assertTrue(css.contains(r), "样式表里没有 " + r);
        }
        assertTrue(js.contains("<div data-msg-error class=\"zq-msg-note\" data-state=\"bad\">") && js.contains("<div data-msg-notice class=\"zq-msg-note\" data-state=\"warn\">"),
                "消息的出错 / 不完整提示没有按 data-state 上色");
    }

    /**
     * 第一百四十九轮（用户：「ai 助手右侧的执行轨迹去掉」）：每一步已经按顺序列在回答里（第一百二十七轮），右边那份是重复的。
     * 右侧只留「产物」（来源、草稿、确认 —— 草稿要在这里确认，不能跟着去掉）；只为那块服务的代码、样式一起没了。
     */
    @Test
    @DisplayName("右侧没有执行轨迹，只留产物；只为它服务的代码和样式也没了")
    void 右侧没有执行轨迹() throws IOException {
        String html = Files.readString(STATIC.resolve("ai-assistant.html"), StandardCharsets.UTF_8);
        assertFalse(html.contains("id=\"zq-steps\"") || html.contains("执行轨迹</strong>") || html.contains("执行轨迹 · 产物"), "右侧还有执行轨迹");
        assertTrue(html.contains("id=\"zq-artifacts\""), "产物也跟着去掉了 —— 草稿没地方确认");
        assertTrue(html.contains("data-zq-label=\"文件\""), "右侧收起后的名字还是旧的");
        String js = SourceText.pageModule("ai-assistant.js");
        for (String gone : List.of("function renderSteps(", "function upsertAgentStep(", "function addAgentStepNote(", "function stepNoteHtml(", "agentSteps")) {
            assertFalse(js.contains(gone), "只为执行轨迹服务的 " + gone + " 还在");
        }
        assertTrue(SourceText.functionBody(js, "function makeStreamApplier(st)").contains("state.agentArtifactRevision = (state.agentArtifactRevision || 0) + 1"),
                "agent.step 事件不再推产物的版本号 —— 正在取的旧快照会盖掉这一轮的新草稿");
        assertFalse(css().contains(".zq-step") || css().contains(".zq-ai-trace"), "执行轨迹的样式还在");
    }
}
