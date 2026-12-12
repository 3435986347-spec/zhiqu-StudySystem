package com.zhiqu.entity;

import com.baomidou.mybatisplus.annotation.*;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("user_ai_memory")
public class UserAiMemory {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    // 明文镜像列迁移/清理时要能写成 null；默认 NOT_NULL 会整列跳过（第三百零一轮 F3/F10）。
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private String memoryText;
    private String encryptedMemoryText;
    private String encryptionVersion;

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;

    @TableField(fill = FieldFill.INSERT_UPDATE)
    private LocalDateTime updatedAt;
}
