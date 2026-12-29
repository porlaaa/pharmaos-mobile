import { useEffect } from "react";
import { BackHandler, Platform } from "react-native";

/**
 * Android's Back button. Unhandled, it leaves the whole app. There is no
 * dependency list, because the handler belongs to the current render.
 */
export function useBack(handle: () => void) {
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      handle();
      return true;
    });
    return () => listener.remove();
  });
}
