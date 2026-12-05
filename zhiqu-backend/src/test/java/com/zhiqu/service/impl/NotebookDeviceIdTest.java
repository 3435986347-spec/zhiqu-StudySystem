package com.zhiqu.service.impl;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * 第二百五十四轮：文件夹对话的设备号由页面生成，服务端只做归一化，不解释内容。
 *
 * <p>坏参数（空、太短、太长、空格、换行）一律当成没带 —— 旧数据本来就没有设备号，页面会退回
 * 「这台电脑知道这个文件夹」那条；不该因为一个坏参数让创建/补记文件夹 500。
 */
class NotebookDeviceIdTest {

    @Test
    @DisplayName("设备号只收 8–64 位字母、数字、下划线和连字符，两头空白去掉；别的当成没带")
    void 设备号归一化() {
        assertEquals("dev-abc-123", AiWorkspaceServiceImpl.normalizeDeviceId("  dev-abc-123  "));
        assertEquals("0b7f3c2e-8a4d-4c1e-9f6a-123456789abc",
                AiWorkspaceServiceImpl.normalizeDeviceId("0b7f3c2e-8a4d-4c1e-9f6a-123456789abc"));
        assertEquals("A1_b-2C3d", AiWorkspaceServiceImpl.normalizeDeviceId("A1_b-2C3d"));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId(null));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId(""));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId("短"));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId("short"));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId("has space in it"));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId("line\nbreak001"));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId("x".repeat(65)));
        assertEquals("", AiWorkspaceServiceImpl.normalizeDeviceId("设备号包含中文十二"));
        assertEquals("x".repeat(64), AiWorkspaceServiceImpl.normalizeDeviceId("x".repeat(64)));
    }
}
