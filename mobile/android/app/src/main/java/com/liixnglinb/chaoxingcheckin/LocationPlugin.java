package com.liixnglinb.chaoxingcheckin;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.List;

/**
 * 本机定位（走系统 LocationManager，不依赖 Google Play Services）。
 *
 * 为什么不用 @capacitor/geolocation：它底层是 FusedLocationProvider，
 * 国内没有 GMS（或 GMS 受限）的手机直接报错，而界面只会看到「定位失败」然后停在兜底坐标。
 * 系统 LocationManager 的 GPS / NETWORK provider 不需要 GMS，有定位权限 + 定位开关就能出结果。
 *
 * 顺序：先看最近一次已知位置（够新够准就秒回）→ 否则向所有可用 provider 要一次更新，
 * 拿到足够准的定位立刻返回，到超时点返回期间最好的一个；一个都没有才报超时。
 */
@CapacitorPlugin(
    name = "Location",
    permissions = {
        @Permission(
            strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION },
            alias = LocationPlugin.LOCATION_ALIAS
        )
    }
)
public class LocationPlugin extends Plugin {

    static final String LOCATION_ALIAS = "location";

    /** 最近一次已知位置多久之内算「够新」（毫秒） */
    private static final long FRESH_MS = 2 * 60 * 1000L;
    /** 已知位置太旧（超过这个时间）就不拿它兜底了，免得把人定位到几小时前的地方 */
    private static final long STALE_MS = 10 * 60 * 1000L;
    /** 已知位置精度上限（米）：太糊的基站定位不能直接当「当前位置」 */
    private static final float FRESH_ACCURACY = 200f;
    /** 拿到这个精度以内的定位就立刻返回，不用等超时 */
    private static final float GOOD_ACCURACY = 60f;

    @PluginMethod
    public void getCurrentPosition(PluginCall call) {
        if (!hasLocationPermission()) {
            requestPermissionForAlias(LOCATION_ALIAS, call, "permissionCallback");
            return;
        }
        locate(call);
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        if (!hasLocationPermission()) {
            call.reject("未授予定位权限", "PERMISSION_DENIED");
            return;
        }
        locate(call);
    }

    /** 打开系统设置：section = app（应用详情页，改权限）/ location（定位开关页） */
    @PluginMethod
    public void openSettings(PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("界面不可用", "UNAVAILABLE");
            return;
        }
        final String section = call.getString("section", "app");
        final Intent intent = "location".equals(section)
            ? new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.getPackageName(), null));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            activity.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("打不开系统设置", "UNAVAILABLE");
        }
    }

    private boolean hasLocationPermission() {
        final Context context = getContext();
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void locate(PluginCall call) {
        final Context context = getContext();
        final LocationManager manager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) {
            call.reject("定位服务不可用", "UNAVAILABLE");
            return;
        }
        final boolean gps = isEnabled(manager, LocationManager.GPS_PROVIDER);
        final boolean network = isEnabled(manager, LocationManager.NETWORK_PROVIDER);
        if (!gps && !network) {
            call.reject("系统定位服务未开启", "LOCATION_DISABLED");
            return;
        }

        final List<String> providers = new ArrayList<>();
        if (gps) providers.add(LocationManager.GPS_PROVIDER);
        if (network) providers.add(LocationManager.NETWORK_PROVIDER);

        final Location last = bestLastKnown(manager, providers);
        if (last != null && isFresh(last) && last.getAccuracy() > 0 && last.getAccuracy() <= FRESH_ACCURACY) {
            resolveWith(call, last);
            return;
        }

        final long timeout = call.getLong("timeout", 8000L);
        new Tracker(call, manager, providers, last).start(timeout);
    }

    private static boolean isEnabled(LocationManager manager, String provider) {
        try {
            return manager.isProviderEnabled(provider);
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isFresh(Location location) {
        return System.currentTimeMillis() - location.getTime() <= FRESH_MS;
    }

    private static boolean isTooStale(Location location) {
        return System.currentTimeMillis() - location.getTime() > STALE_MS;
    }

    /** 所有可用 provider 里最新的一次已知位置 */
    private static Location bestLastKnown(LocationManager manager, List<String> providers) {
        Location best = null;
        for (String provider : providers) {
            try {
                final Location candidate = manager.getLastKnownLocation(provider);
                if (candidate == null) continue;
                if (best == null || candidate.getTime() > best.getTime()) best = candidate;
            } catch (SecurityException e) {
                // 没权限：调用方已经检查过，这里直接跳过
            } catch (Exception e) {
                // 个别 ROM 的 provider 读不到，跳过
            }
        }
        return best;
    }

    /** 新定位是否比当前最好的更值得用：明显更准，或者明显更新 */
    private static boolean isBetter(Location candidate, Location current) {
        if (current == null) return true;
        final boolean moreAccurate = candidate.getAccuracy() > 0
            && (current.getAccuracy() <= 0 || candidate.getAccuracy() <= current.getAccuracy() * 0.8f);
        final boolean newer = candidate.getTime() > current.getTime() + 30 * 1000L;
        return moreAccurate || newer;
    }

    private static void resolveWith(PluginCall call, Location location) {
        final JSObject ret = new JSObject();
        ret.put("latitude", location.getLatitude());
        ret.put("longitude", location.getLongitude());
        ret.put("accuracy", location.getAccuracy());
        ret.put("timestamp", location.getTime());
        ret.put("provider", location.getProvider());
        call.resolve(ret);
    }

    /** 一次定位请求：超时、首个足够准的结果、异常都只结算一次 */
    private final class Tracker implements LocationListener {

        private final PluginCall call;
        private final LocationManager manager;
        private final List<String> providers;
        private final Handler handler = new Handler(Looper.getMainLooper());
        private final Runnable onTimeout = new Runnable() {
            @Override
            public void run() {
                finish();
            }
        };

        private Location best;
        private boolean settled = false;

        Tracker(PluginCall call, LocationManager manager, List<String> providers, Location last) {
            this.call = call;
            this.manager = manager;
            this.providers = providers;
            this.best = last;
        }

        void start(long timeout) {
            handler.postDelayed(onTimeout, timeout);
            try {
                for (String provider : providers) {
                    manager.requestLocationUpdates(provider, 0L, 0f, this, Looper.getMainLooper());
                }
            } catch (SecurityException e) {
                settle("未授予定位权限", "PERMISSION_DENIED");
            } catch (Exception e) {
                settle("定位服务不可用", "UNAVAILABLE");
            }
        }

        @Override
        public void onLocationChanged(Location location) {
            if (settled || location == null) return;
            if (isBetter(location, best)) best = location;
            if (location.getAccuracy() > 0 && location.getAccuracy() <= GOOD_ACCURACY) finish();
        }

        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) {
            // 旧接口：状态变化不影响「拿到坐标就返回」
        }

        @Override
        public void onProviderEnabled(String provider) {
            // 运行中才打开定位：下一次请求就会带上它
        }

        @Override
        public void onProviderDisabled(String provider) {
            // 关掉一个 provider 不代表定位不了：还有别的 provider 在给结果
        }

        private void finish() {
            if (settled) return;
            if (best != null && !isTooStale(best)) {
                settle(null, null);
            } else {
                settle("定位超时", "TIMEOUT");
            }
        }

        private void settle(String error, String code) {
            if (settled) return;
            settled = true;
            handler.removeCallbacks(onTimeout);
            try {
                manager.removeUpdates(this);
            } catch (Exception e) {
                // 已经摘掉或 context 没了：不影响结算
            }
            if (error != null) {
                call.reject(error, code);
            } else {
                resolveWith(call, best);
            }
        }
    }
}
