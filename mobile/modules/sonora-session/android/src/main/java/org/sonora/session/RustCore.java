package org.sonora.session;

import android.content.Context;

/** JNI facade for the Rust playback and provider engine. */
public final class RustCore {
  static {
    System.loadLibrary("sonora_mobile");
  }

  private RustCore() {}

  public static native void initializeAudio(Context context);
  public static native void initializeTls(Context context);
  public static native String requestNative(String request, String cacheDirectory);
}
