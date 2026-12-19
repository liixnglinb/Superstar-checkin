package com.liixnglinb.chaoxingcheckin;

import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

/**
 * 启动闸门：先做完整性/环境校验，通过后才进入 MainActivity（Capacitor WebView）。
 * 不通过时只显示原生阻断页，不创建 WebView、不加载任何前端资源。
 */
public class GateActivity extends AppCompatActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        GuardCore.Result r = GuardCore.check(this);
        // 冗余再直接调一次原生环境检测：即便 GuardCore 里的某段 Java 被改掉，这里仍会拦
        if (r.ok && (!GuardNative.isLoaded() || GuardNative.checkEnvironment() != 0)) {
            r = new GuardCore.Result(false, "native-env");
        }
        if (r.ok) {
            startActivity(new Intent(this, MainActivity.class));
            finish();
            return;
        }
        setContentView(buildBlockedView());
    }

    private LinearLayout buildBlockedView() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.WHITE);
        int pad = Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 32, getResources().getDisplayMetrics()));
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText(GuardCore.BLOCK_TITLE);
        title.setTextColor(0xFF111827);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);

        TextView desc = new TextView(this);
        desc.setText(GuardCore.BLOCK_MESSAGE);
        desc.setTextColor(0xFF4B5563);
        desc.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        desc.setGravity(Gravity.CENTER);
        desc.setLineSpacing(0f, 1.4f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 12, getResources().getDisplayMetrics()));

        root.addView(title);
        root.addView(desc, lp);
        return root;
    }
}
