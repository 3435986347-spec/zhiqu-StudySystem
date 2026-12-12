package com.zhiqu.util;

import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * PDF 渲染的资源上限（第三百零一轮 G5）：正常页照常渲染，超大页降 DPI 或拒绝，不能把服务器堆打爆。
 */
class FileParseUtilTest {

    private static MockMultipartFile pdf(PDRectangle size) throws IOException {
        try (PDDocument doc = new PDDocument()) {
            doc.addPage(new PDPage(size));
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            doc.save(out);
            return new MockMultipartFile("file", "test.pdf", "application/pdf", out.toByteArray());
        }
    }

    @Test
    void 正常A4页照常渲染() throws Exception {
        List<FileParseUtil.PdfPageImage> images = FileParseUtil.extractPdfPageImages(pdf(PDRectangle.A4), 5);
        assertEquals(1, images.size());
        assertTrue(images.get(0).base64().length() > 100, "渲染出来的图片是空的");
    }

    @Test
    void 超大页面拒绝渲染而不是吃光内存() throws Exception {
        IOException e = assertThrows(IOException.class,
                () -> FileParseUtil.extractPdfPageImages(pdf(new PDRectangle(5000, 5000)), 1));
        assertTrue(e.getMessage().contains("尺寸过大"), "实际：" + e.getMessage());
    }

    @Test
    void 渲染页数有上限() throws Exception {
        try (PDDocument doc = new PDDocument()) {
            for (int i = 0; i < 15; i++) doc.addPage(new PDPage(PDRectangle.A4));
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            doc.save(out);
            MockMultipartFile file = new MockMultipartFile("file", "many.pdf", "application/pdf", out.toByteArray());
            List<FileParseUtil.PdfPageImage> images = FileParseUtil.extractPdfPageImages(file, 100);
            assertEquals(FileParseUtil.MAX_PDF_IMAGE_PAGES, images.size(), "一次渲染的页数没有上限");
        }
    }
}
