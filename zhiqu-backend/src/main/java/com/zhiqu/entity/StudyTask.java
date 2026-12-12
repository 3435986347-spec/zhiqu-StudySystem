package com.zhiqu.entity;

import com.baomidou.mybatisplus.annotation.*;
import com.fasterxml.jackson.annotation.JsonIgnore;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("study_task")
public class StudyTask {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    private String title;
    /*
     * 密文与加密版本只在库里用，不进接口回包。原来任务列表里每条都带着明文标题、密文标题、明文描述、密文描述 ——
     * 页面从不读密文，回包白白多出一倍的文字；一个页面拿全部任务时这就是实打实的体积（也没理由把密文递出去）。
     */
    @JsonIgnore
    private String encryptedTitle;
    // 可清空的字段必须显式 ALWAYS：MyBatis-Plus 默认 NOT_NULL，updateById 会把 null 整列跳过，
    // 于是「清空描述 / 截止时间 / 提醒」「完成改回未完成清 completedAt」永远写不进去（第三百零一轮 F32）。
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private String description;
    @JsonIgnore
    private String encryptedDescription;
    @JsonIgnore
    private String encryptionVersion;
    private Integer quadrant;
    private Integer priority;
    private Integer status;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private LocalDateTime startTime;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private Integer durationMinutes;
    private Integer repeatWeeks;
    private String repeatGroupId;
    private Integer repeatWeekNumber;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private String taskType;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private Integer difficulty;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private String aiReminderReason;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private LocalDateTime deadline;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private LocalDateTime reminderTime;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private LocalDateTime completedAt;

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;

    @TableField(fill = FieldFill.INSERT_UPDATE)
    private LocalDateTime updatedAt;

    @Version
    private Integer version;

    @TableLogic
    private Integer deleted;
}
