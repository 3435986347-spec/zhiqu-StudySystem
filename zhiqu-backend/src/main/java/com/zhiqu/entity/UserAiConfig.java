package com.zhiqu.entity;

import com.baomidou.mybatisplus.annotation.*;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("user_ai_config")
public class UserAiConfig {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    private String apiUrl;
    // 旧明文 Key 迁移/清理时要能写成 null；默认 NOT_NULL 会整列跳过（第三百零一轮 F3/F10）。
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private String apiKey;
    private String modelName;

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;

    @TableField(fill = FieldFill.INSERT_UPDATE)
    private LocalDateTime updatedAt;
}
