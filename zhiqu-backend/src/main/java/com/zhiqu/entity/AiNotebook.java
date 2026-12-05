package com.zhiqu.entity;

import com.baomidou.mybatisplus.annotation.*;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("ai_notebook")
public class AiNotebook {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    private String title;
    private String description;
    /** 这段对话属于哪个本机文件夹。空的是只聊天。 */
    private String folderPath;
    /**
     * 文件夹里的对话在哪台设备上建的（第二百五十四轮）。只聊天不按设备分：这一列空的照旧所有设备都能看到；
     * 旧数据的文件夹对话也没有设备号，页面按「这台电脑知道这个文件夹」来认。
     */
    private String deviceId;
    private String status;

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;

    @TableField(fill = FieldFill.INSERT_UPDATE)
    private LocalDateTime updatedAt;

    @TableLogic
    private Integer deleted;
}
