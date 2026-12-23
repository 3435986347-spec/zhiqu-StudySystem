package com.zhiqu.config;

import com.zhiqu.security.JwtAuthenticationFilter;
import jakarta.servlet.DispatcherType;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

@Configuration
public class SecurityConfig {
    private final JwtAuthenticationFilter jwtAuthenticationFilter;

    public SecurityConfig(JwtAuthenticationFilter jwtAuthenticationFilter) {
        this.jwtAuthenticationFilter = jwtAuthenticationFilter;
    }

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
                .csrf(csrf -> csrf.disable())
                .cors(Customizer.withDefaults())
                .sessionManagement(sm -> sm.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                        // SSE(SseEmitter)完成时 Tomcat 以 ASYNC dispatch 重新进入过滤链,无状态部署下
                        // SecurityContext 已不存在:不放行会 AccessDenied 并异常切断响应(缺终止 chunk),
                        // 浏览器 fetch 读取器报 network error。鉴权在初始 REQUEST dispatch 已完成,放行内部重入不削弱安全。
                        .dispatcherTypeMatchers(DispatcherType.ASYNC).permitAll()
                        .requestMatchers(
                                "/api/auth/**",
                                "/api/analytics/event",
                                "/api/calendar/feed/*",
                                "/api/public/shares/*",
                                "/s/*",
                                // 设备码登录：命令行此时还没有任何凭据；deviceCode 本身就是凭据
                                "/api/harness/device/start",
                                "/api/harness/device/poll",
                                // 服务器版本 / 命令行最低版本 —— 新版本提示在登录前也要能读
                                "/api/harness/meta",
                                // 下载桌面版（第八十二轮）：落地页上没登录也要能下；只认平台名，文件名不从请求里来
                                "/api/desktop/downloads",
                                "/api/desktop/downloads/*",
                                "/v3/api-docs/**",
                                "/swagger-ui/**",
                                "/uploads/**",
                                "/",
                                "/favicon.ico",
                                "/index.html",
                                "/dashboard.html",
                                "/ai-assistant.html",
                                "/shared-plans.html",
                                "/knowledge-wiki.html",
                                "/admin.html",
                                "/account-admin.html",
                                "/feedback-admin.html",
                                "/shared-plan-admin.html",
                                "/tasks.html",
                                "/routines.html",
                                "/statistics.html",
                                "/achievement.html",
                                "/profile.html",
                                "/mini.html",
                                "/manifest.json",
                                "/service-worker.js",
                                "/vendor/**",
                                "/assets/**"
                        ).permitAll()
                        .anyRequest().authenticated()
                )
                .addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class)
                .httpBasic(httpBasic -> httpBasic.disable())
                .formLogin(form -> form.disable());
        return http.build();
    }

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }
}
