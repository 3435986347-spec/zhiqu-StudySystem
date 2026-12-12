package com.zhiqu.util;

import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.rendering.ImageType;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.poi.openxml4j.util.ZipSecureFile;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.usermodel.WorkbookFactory;
import org.springframework.web.multipart.MultipartFile;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

public class FileParseUtil {
    /** 全文抽取最多看这么多页；剩下的页不渲染、不抽文本（第三百零一轮 G5）。 */
    static final int MAX_PDF_TEXT_PAGES = 300;
    /** 一次最多渲染这么多页（视觉模型只看前几页；再多是上传者自己的问题，不该把堆打爆）。 */
    static final int MAX_PDF_IMAGE_PAGES = 10;
    /** 单页最多渲染这么多像素（4M ≈ A4 在 144 DPI 的 2 倍），超了降 DPI；降到 36 还超就拒绝。 */
    static final long MAX_RENDER_PIXELS = 4_000_000L;
    /** Excel 一格最多这么多列、一格文字最多这么长（第三百零一轮 G6）：20MB 的 xlsx 解压后可放大到数 GB。 */
    static final int MAX_EXCEL_COLUMNS = 200;
    static final int MAX_EXCEL_CELL_CHARS = 1000;
    static final int MAX_EXCEL_TEXT_CHARS = 15_000;

    /** 判断文件是否为图片 */
    public static boolean isImage(String contentType) {
        return contentType != null && (
                contentType.startsWith("image/png") ||
                contentType.startsWith("image/jpeg") ||
                contentType.startsWith("image/jpg") ||
                contentType.startsWith("image/gif") ||
                contentType.startsWith("image/webp") ||
                contentType.startsWith("image/bmp")
        );
    }

    /** 判断文件是否为 PDF */
    public static boolean isPdf(String contentType) {
        return "application/pdf".equals(contentType);
    }

    /** 判断文件是否为 Excel 表格 */
    public static boolean isExcel(String contentType, String fileName) {
        if (contentType != null && (
                contentType.contains("spreadsheet") ||
                contentType.contains("excel") ||
                contentType.contains("ms-excel")
        )) return true;

        if (fileName == null) return false;
        String lower = fileName.toLowerCase();
        return lower.endsWith(".xlsx") || lower.endsWith(".xls");
    }

    /** 判断文件是否为文本类 */
    public static boolean isText(String contentType, String fileName) {
        if (contentType != null && (
                contentType.startsWith("text/") ||
                contentType.contains("json") ||
                contentType.contains("csv") ||
                contentType.contains("xml")
        )) return true;

        if (fileName == null) return false;
        String lower = fileName.toLowerCase();
        return lower.endsWith(".txt") || lower.endsWith(".md") ||
               lower.endsWith(".csv") || lower.endsWith(".json") ||
               lower.endsWith(".xml") || lower.endsWith(".log") ||
               lower.endsWith(".yaml") || lower.endsWith(".yml");
    }

    /**
     * 提取 PDF 文本内容（最多 15000 字符）
     */
    public static String extractPdfText(MultipartFile file) throws IOException {
        try (PDDocument doc = Loader.loadPDF(file.getBytes())) {
            int pages = doc.getNumberOfPages();
            PDFTextStripper stripper = new PDFTextStripper();
            // 只抽前 MAX_PDF_TEXT_PAGES 页：一份几千页的 PDF 全文抽取会占住请求线程几分钟。
            stripper.setStartPage(1);
            stripper.setEndPage(Math.min(pages, MAX_PDF_TEXT_PAGES));
            String text = stripper.getText(doc);
            if (pages > MAX_PDF_TEXT_PAGES) {
                text = "...（PDF 共 " + pages + " 页，只提取前 " + MAX_PDF_TEXT_PAGES + " 页）\n" + text;
            }
            if (text.length() > 15000) {
                text = text.substring(0, 15000) + "\n...(内容过长已截断)";
            }
            return text;
        }
    }

    /** 将 PDF 前几页渲染为图片，供视觉模型识别扫描版 PDF */
    public static List<PdfPageImage> extractPdfPageImages(MultipartFile file, int maxPages) throws IOException {
        List<PdfPageImage> images = new ArrayList<>();
        try (PDDocument doc = Loader.loadPDF(file.getBytes())) {
            PDFRenderer renderer = new PDFRenderer(doc);
            int pageCount = Math.min(Math.max(maxPages, 1),
                    Math.min(doc.getNumberOfPages(), MAX_PDF_IMAGE_PAGES));
            for (int i = 0; i < pageCount; i++) {
                PDPage page = doc.getPage(i);
                PDRectangle box = page.getMediaBox();
                double area = Math.max(1d, box.getWidth() * box.getHeight());
                int dpi = 144;
                double pixels = area * Math.pow(dpi / 72d, 2);
                if (pixels > MAX_RENDER_PIXELS) {
                    // 扫描件/恶意构造的超大页面：先降 DPI；降到 36 还超就拒绝，不拿堆去赌。
                    dpi = (int) Math.floor(72d * Math.sqrt(MAX_RENDER_PIXELS / area));
                    if (dpi < 36) {
                        throw new IOException("PDF 第 " + (i + 1) + " 页尺寸过大（"
                                + Math.round(box.getWidth()) + "×" + Math.round(box.getHeight()) + " pt），无法安全渲染");
                    }
                }
                BufferedImage image = renderer.renderImageWithDPI(i, dpi, ImageType.RGB);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                ImageIO.write(image, "png", out);
                images.add(new PdfPageImage(i + 1, Base64.getEncoder().encodeToString(out.toByteArray()), "image/png"));
            }
        }
        return images;
    }

    /** 提取 Excel 表格为模型可读文本 */
    public static String extractExcelText(MultipartFile file) throws IOException {
        // 先把解压上限压住：一个 20MB 的 xlsx 可以解出几 GB 的 XML / 共享字符串（第三百零一轮 G6）。
        try {
            ZipSecureFile.setMaxTextSize(20_000_000L);
            ZipSecureFile.setMaxEntrySize(50_000_000L);
        } catch (RuntimeException ignored) {
            // 老版本 POI 没有这些开关也不影响下面的行列上限
        }
        StringBuilder sb = new StringBuilder();
        DataFormatter formatter = new DataFormatter();
        try (Workbook workbook = WorkbookFactory.create(file.getInputStream())) {
            int sheetLimit = Math.min(workbook.getNumberOfSheets(), 8);
            for (int s = 0; s < sheetLimit; s++) {
                Sheet sheet = workbook.getSheetAt(s);
                sb.append("Sheet: ").append(sheet.getSheetName()).append('\n');
                int rowCount = 0;
                for (Row row : sheet) {
                    if (rowCount++ >= 300) {
                        sb.append("...(sheet rows truncated)\n");
                        break;
                    }
                    List<String> cells = new ArrayList<>();
                    short lastCell = row.getLastCellNum();
                    int columns = Math.min(Math.max(lastCell, 0), MAX_EXCEL_COLUMNS);
                    for (int c = 0; c < columns; c++) {
                        String cell = formatter.formatCellValue(row.getCell(c)).trim();
                        if (cell.length() > MAX_EXCEL_CELL_CHARS) {
                            cell = cell.substring(0, MAX_EXCEL_CELL_CHARS) + "…";
                        }
                        cells.add(cell);
                    }
                    if (lastCell > MAX_EXCEL_COLUMNS) cells.add("…");
                    sb.append(String.join(" | ", cells)).append('\n');
                    if (sb.length() > MAX_EXCEL_TEXT_CHARS) {
                        return sb.substring(0, MAX_EXCEL_TEXT_CHARS) + "\n...(内容过长已截断)";
                    }
                }
                sb.append('\n');
            }
        }
        return sb.toString();
    }

    /** 将图片文件转为 Base64 字符串 */
    public static String imageToBase64(MultipartFile file) throws IOException {
        return Base64.getEncoder().encodeToString(file.getBytes());
    }

    /** 获取图片的标准 MIME 类型 */
    public static String getImageMediaType(String contentType) {
        if (contentType == null) return "image/png";
        if (contentType.contains("jpeg") || contentType.contains("jpg")) return "image/jpeg";
        if (contentType.contains("gif"))  return "image/gif";
        if (contentType.contains("webp")) return "image/webp";
        return "image/png";
    }

    public record PdfPageImage(int pageNumber, String base64, String mediaType) {
    }
}
