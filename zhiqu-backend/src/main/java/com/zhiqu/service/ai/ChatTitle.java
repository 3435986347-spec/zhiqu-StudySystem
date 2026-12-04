package com.zhiqu.service.ai;

/**
 * 把模型给的一句话收成对话标题（第二百三十二轮）。
 *
 * <p>只认第一行，去掉引号和「标题：」这种前缀，超过 {@link #MAX_CHARS} 个字就截断。
 * 「新对话」「默认 Notebook」「未命名聊天」是还没起名的占位，不能当成模型给出的标题写回去。
 */
public final class ChatTitle {
    public static final int MAX_CHARS = 20;

    /** 主题，不是把用户的第一句话截到 20 个字。网页和桌面共用这一句。 */
    public static final String PROMPT = "你在给这段对话起一个短标题。根据用户的第一句话，写出这件事的主题，具体、好认，像一个文件名。"
            + "不要复述原话，不要「帮我」「请」「请问」，不要引号、书名号和句号。不超过16个字。只输出标题本身。";

    private ChatTitle() {
    }

    public static boolean placeholder(String title) {
        if (title == null) {
            return false;
        }
        String trimmed = title.trim();
        return "新对话".equals(trimmed) || "默认 Notebook".equals(trimmed) || "未命名聊天".equals(trimmed);
    }

    public static String clean(String raw) {
        if (raw == null) {
            return "";
        }
        String title = raw.trim();
        int lineBreak = indexOfLineBreak(title);
        if (lineBreak >= 0) {
            title = title.substring(0, lineBreak).trim();
        }
        title = title.replaceFirst("^(标题|题目)\\s*[:：]\\s*", "");
        title = title.replaceAll("^[\\s\"'“”「」『』《》]+|[\\s\"'“”「」『』《》。.!！?？]+$", "");
        title = title.replaceAll("\\s+", " ").trim();
        if (title.length() > MAX_CHARS) {
            title = title.substring(0, MAX_CHARS).trim();
        }
        if (title.isEmpty() || placeholder(title)) {
            return "";
        }
        return title;
    }

    private static int indexOfLineBreak(String title) {
        int newline = title.indexOf('\n');
        int carriage = title.indexOf('\r');
        if (newline < 0) {
            return carriage;
        }
        if (carriage < 0) {
            return newline;
        }
        return Math.min(newline, carriage);
    }
}
