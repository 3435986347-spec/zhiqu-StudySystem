package com.zhiqu.common;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 系统页保留标题的归一必须和知识库按标题找页的口径一致（第三百零一轮 F34）。
 */
class SystemPageTitlesTest {

    @Test
    void 空白和大小写不同的保留标题都算系统页() {
        assertTrue(SystemPageTitles.matches("index"));
        assertTrue(SystemPageTitles.matches(" INDEX "));
        assertTrue(SystemPageTitles.matches("log"));
        assertTrue(SystemPageTitles.matches("Wiki 维护规则"));
        assertTrue(SystemPageTitles.matches("Wiki维护规则"));
        assertTrue(SystemPageTitles.matches("wiki 维护 规则"));
    }

    @Test
    void 不是保留标题的不能被误判() {
        assertFalse(SystemPageTitles.matches("学习守则"));
        assertFalse(SystemPageTitles.matches("我的 index"));
        assertFalse(SystemPageTitles.matches("index 2"));
        assertFalse(SystemPageTitles.matches("Wiki 维护规则（旧）"));
        assertFalse(SystemPageTitles.matches(null));
    }
}
