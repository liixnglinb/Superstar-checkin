package com.liixnglinb.chaoxingcheckin.spike;

import com.hyphenate.EMMessageListener;
import com.hyphenate.chat.EMGroupReadAck;
import com.hyphenate.chat.EMMessage;

import java.util.List;

/**
 * 环信 EMMessageListener 的空实现（Java 写）。
 *
 * 用 Java 而不是 Kotlin：接口里个别方法的泛型签名是原始 List，
 * Kotlin 覆写时会报「overrides nothing」；Java 按擦除后的签名匹配，怎么写都能编过。
 * Kotlin 侧只需要继承它并覆写 onMessageReceived。
 */
public class EmMessageListenerAdapter implements EMMessageListener {

    @Override
    public void onMessageReceived(List<EMMessage> list) {
    }

    @Override
    public void onCmdMessageReceived(List<EMMessage> list) {
    }

    @Override
    public void onMessageRead(List<EMMessage> list) {
    }

    @Override
    public void onMessageDelivered(List<EMMessage> list) {
    }

    @Override
    public void onMessageChanged(EMMessage message, Object change) {
    }

    @Override
    public void onGroupMessageRead(List<EMGroupReadAck> list) {
    }

    @Override
    public void onMessageRecalled(List<EMMessage> list) {
    }

    @Override
    public void onReadAckForGroupMessageUpdated(List<EMGroupReadAck> list) {
    }
}
