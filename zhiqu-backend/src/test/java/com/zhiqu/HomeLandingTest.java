package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 落地页（第二百六十一轮：照 Claude 首页的版式重画）。
 *
 * <p>原来的首页轮播（第四十六轮）没了：四张界面截图改成首屏标题两侧的小卡片，页签换成「让知趣替你干活」的场景页签。
 * 行为判据在 node 上跑发布的那份 index.html（{@code home-roles-check.js}）。
 */
class HomeLandingTest {

    private static final Path STATIC = Path.of("src/main/resources/static");

    private static String html() throws IOException {
        return Files.readString(STATIC.resolve("index.html"), StandardCharsets.UTF_8);
    }

    /** WebP 的宽高（VP8 / VP8L / VP8X 三种都认）；不是 WebP 返回 null */
    static int[] webpSize(Path file) throws IOException {
        byte[] b = Files.readAllBytes(file);
        if (b.length < 30 || !new String(b, 0, 4, StandardCharsets.US_ASCII).equals("RIFF") || !new String(b, 8, 4, StandardCharsets.US_ASCII).equals("WEBP")) return null;
        String chunk = new String(b, 12, 4, StandardCharsets.US_ASCII);
        switch (chunk) {
            case "VP8 ":   // 有损：帧头 3 字节 + 起始码 9d 01 2a，之后两个 14 位的宽高
                return new int[]{((b[26] & 0xff) | (b[27] & 0xff) << 8) & 0x3fff, ((b[28] & 0xff) | (b[29] & 0xff) << 8) & 0x3fff};
            case "VP8L": {   // 无损：签名 0x2f 之后，宽 -1、高 -1 各 14 位
                return new int[]{((b[21] & 0xff) | (b[22] & 0xff) << 8) & 0x3fff, ((b[23] & 0xff) | (b[24] & 0xff) << 8) & 0x3fff};
            }
            case "VP8X":   // 扩展：画布宽 -1、高 -1 各 24 位
                return new int[]{((b[24] & 0xff) | (b[25] & 0xff) << 8) & 0x3fff, ((b[26] & 0xff) | (b[27] & 0xff) << 8) & 0x3fff};
            default:
                return null;
        }
    }

    @Test
    @DisplayName("首屏四张小卡片各带浅、深两张截图，尺寸与 HTML 一致且足够清晰；shots 目录里没有没人用的旧图")
    void 截图() throws IOException {
        String html = html();
        Matcher card = Pattern.compile("<figure class=\"zq-hcard zq-hcard-(\\d)\"[^>]*>([\\s\\S]*?)</figure>").matcher(html);
        List<String> bad = new ArrayList<>();
        TreeSet<String> used = new TreeSet<>();
        int cards = 0;
        while (card.find()) {
            cards++;
            String body = card.group(2);
            if (!body.contains("<figcaption>")) bad.add("卡片 " + card.group(1) + " 没有名字");
            for (String theme : List.of("light", "dark")) {
                Matcher img = Pattern.compile("<img class=\"zq-shot-" + theme + "\" src=\"assets/shots/([a-z-]+-" + theme + "\\.webp)\\?v=[^\"]+\" alt=\"[^\"]+\" width=\"(\\d+)\" height=\"(\\d+)\" loading=\"lazy\"").matcher(body);
                if (!img.find()) { bad.add("卡片 " + card.group(1) + " 没有" + theme + "那张（或者少了宽高 / 懒加载）"); continue; }
                Path file = STATIC.resolve("assets/shots/" + img.group(1));
                used.add(img.group(1));
                int[] size = Files.exists(file) ? webpSize(file) : null;
                if (size == null) bad.add(img.group(1) + " 不在或不是 WebP");
                else if (size[0] != Integer.parseInt(img.group(2)) || size[1] != Integer.parseInt(img.group(3))
                        || size[0] < 1280 || size[1] < 800 || Math.abs((double) size[0] / size[1] - 1.6) > 0.01)
                    bad.add(img.group(1) + " 尺寸不符或不足 16:10 的 1280 × 800：" + size[0] + " × " + size[1]);
            }
        }
        assertEquals(4, cards, "首屏周围应该正好四张小卡片（AI 助手 / 看板 / 任务 / 知识 Wiki），找到 " + cards + " 张");
        assertEquals(List.of(), bad);
        try (Stream<Path> files = Files.list(STATIC.resolve("assets/shots"))) {
            TreeSet<String> onDisk = files.map(p -> p.getFileName().toString()).collect(Collectors.toCollection(TreeSet::new));
            assertEquals(used, onDisk, "shots 目录里的图和首页用到的不一致（旧图没删，或者引用了不存在的图）");
        }
    }

    @Test
    @DisplayName("样子：看不见的那一套 display:none（懒加载就不下载）；body 里没有内联样式；登录 / 注册、下载和备案号都还在")
    void 样子() throws IOException {
        String html = html();
        assertTrue(html.contains("html[data-zq-mode=\"dark\"] .zq-shot-light,html:not([data-zq-mode=\"dark\"]) .zq-shot-dark{display:none;}"),
                "浅 / 深两套截图没有跟着页面的明暗换（或者看不见的那一套没有 display:none，会一起下载）");
        assertFalse(html.substring(html.indexOf("<body")).contains("style="), "落地页又写了内联样式");
        assertFalse(html.contains("INTERVAL"), "首页不该再有自动轮播的定时器");
        assertTrue(html.contains("data-auth=\"login\"") && html.contains("data-auth=\"register\""), "登录 / 注册入口不见了");
        assertTrue(html.contains("data-zq-download"), "下载桌面版的入口不见了");
        assertTrue(html.contains("beian.miit.gov.cn"), "备案号链接不见了");
    }

    @Test
    @DisplayName("行为（在 node 里真跑 index.html 里那段脚本）：点一下 / 左右键 / Home / End 切场景页签，不自动换")
    void 行为() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/home-roles-check.js"), STATIC.resolve("index.html")), "home-roles-check.js 没有全绿");
    }

    @Test
    @DisplayName("落地页加载 zhiqu-ui.js（图标和悬停提示由它画），且在 zhiqu-api.js 前面")
    void 图标有人画() throws IOException {
        String html = html();
        int ui = html.indexOf("<script src=\"assets/zhiqu-ui.js?v=");
        int api = html.indexOf("<script src=\"assets/zhiqu-api.js?v=");
        assertTrue(ui > 0 && api > ui, "落地页没加载 zhiqu-ui.js（或者在 zhiqu-api.js 后面）—— data-zq-icon 的占位没人填");
        Matcher ph = Pattern.compile("data-zq-icon=\"([a-z-]+)\"").matcher(html);
        int n = 0;
        while (ph.find()) n++;
        assertEquals(7, n, "落地页应该有 7 个图标占位（深浅色按钮、下载桌面版、复制安装命令、命令行区四条特点）");
    }
}
