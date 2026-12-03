package com.zhiqu.service.ai;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ChatTitleTest {
    @Test
    @DisplayName("标题只留第一行，去掉引号和「标题：」，占位名不算标题")
    void 清洗标题() {
        assertEquals("整理周计划", ChatTitle.clean("「整理周计划」。"));
        assertEquals("看一下物理题", ChatTitle.clean("标题：看一下物理题\n后面是解释，不要"));
        assertEquals("", ChatTitle.clean("新对话"));
        assertEquals("", ChatTitle.clean("  \"\"  "));
        assertTrue(ChatTitle.placeholder("默认 Notebook"));
        assertTrue(ChatTitle.placeholder("未命名聊天"), "文件夹里新开的对话发出第一句之前也是占位名");
        assertEquals("", ChatTitle.clean("未命名聊天"));
        assertFalse(ChatTitle.placeholder("整理周计划"));
        assertEquals(20, ChatTitle.clean("一二三四五六七八九十一二三四五六七八九十超出").length());
        assertEquals("一二三四五六七八九十", ChatTitle.clean("一二三四五六七八九十"));
    }
}
