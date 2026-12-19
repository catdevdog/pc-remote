package io.github.catdevdog.pcremote;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 웹 코드에서 쓰는 네이티브 기능(PC 찾기, 화면 유지, 몰입 모드, 기기 이름)
        registerPlugin(PcRemotePlugin.class);
        super.onCreate(savedInstanceState);
        // 상태바·내비게이션바·키보드 여백은 Capacitor SystemBars(기본 native 모드)가 처리한다
    }
}
