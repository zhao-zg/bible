package com.bible.reader;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        // 热更：冷启动修复（state 重置/待确认回退）必须在 super.onCreate() 之前执行
        HotUpdatePlugin.prepareBoot(this);
        registerPlugin(HotUpdatePlugin.class);

        // 重要：必须在 super.onCreate() 之前注册自定义插件
        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(NativeTTSPlugin.class);

        // 提前绑定 TTS 引擎，省去 2-3 秒初始化延迟
        TTSForegroundService.prewarmTts(this);
        super.onCreate(savedInstanceState);
    }
}
