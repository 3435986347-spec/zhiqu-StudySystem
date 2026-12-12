package com.zhiqu.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.zhiqu.entity.DevicePushToken;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
public interface DevicePushTokenMapper extends BaseMapper<DevicePushToken> {

    /** 连软删的行一起找：软删行仍占着 (user_id, endpoint_hash) 唯一键（第三百零一轮 F37）。 */
    @Select("SELECT * FROM device_push_token WHERE user_id = #{userId} AND endpoint_hash = #{endpointHash} LIMIT 1")
    DevicePushToken selectIncludingDeleted(@Param("userId") Long userId, @Param("endpointHash") String endpointHash);

    @Update("UPDATE device_push_token SET deleted = 0 WHERE id = #{id}")
    int restore(@Param("id") Long id);
}
