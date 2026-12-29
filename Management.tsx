import { useEffect, useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Text,
  TextInput,
  Vibration,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import { ApiError, sessionEnded, type Branch, type Session } from "./api";
import Frame, { output } from "./Frame";
import bundle from "./management.json";

type Reply = (response: object) => void;
export type FrameProps = {
  receive: (raw: string, reply: Reply) => Promise<void>;
};
type Props = {
  session: Session;
  branch: Branch;
  initialModule: string;
  initialWorkspace: string;
  switchTo: (b: Branch) => void;
  close: () => void;
  exit: (reason?: string) => void;
};
const routes = new Set(bundle.routes);
export default function Management({
  session,
  branch,
  initialModule,
  initialWorkspace,
  switchTo,
  close,
  exit,
}: Props) {
  const [permission, request] = useCameraPermissions();
  const [camera, show] = useState(false);
  const [scanning, scan] = useState(false);
  const [manual, setManual] = useState("");
  const [note, setNote] = useState("");
  const [torch, setTorch] = useState(false);
  const pending = useRef<((value: string) => void) | null>(null);
  const wholesale = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  function finish(code = "") {
    const done = pending.current;
    pending.current = null;
    setTorch(false);
    show(false);
    scan(false);
    done?.(code.trim());
  }
  async function openCamera() {
    try {
      if (!permission?.granted && !(await request()).granted) {
        setNote("ไม่มีสิทธิ์กล้อง กรุณากรอกรหัสเองหรืออนุญาตกล้องในการตั้งค่า");
        return;
      }
      if (pending.current) scan(true);
    } catch {
      setNote("เปิดกล้องไม่ได้ กรุณากรอกรหัสเอง");
    }
  }
  async function receive(raw: string, reply: Reply) {
    let id;
    try {
      const msg = JSON.parse(raw);
      id = msg.id;
      if (typeof id !== "string" || id.length > 100) return;
      const { action, path, method, key, data } = msg;
      let value;
      switch (action) {
        case "profile":
          value = {
            me: session.profile,
            selected: branch.branch_id,
            workspace: initialWorkspace,
            initial: bundle.modules.some(
              ({ path, scope }) =>
                path === initialModule &&
                session.permissions.some((p) => p === "*" || p === scope),
            )
              ? initialModule
              : "",
          };
          break;
        case "exit":
          exit();
          return;
        case "branch": {
          const next = session.branches.find(
            (b) => b.branch_id === msg.selected,
          );
          if (!next) throw Error("ไม่มีสิทธิ์สาขา");
          switchTo(next);
          return;
        }
        case "scan":
          if (pending.current) throw Error("กำลังสแกน");
          value = await new Promise((resolve) => {
            pending.current = resolve;
            setManual("");
            setNote("");
            show(true);
          });
          break;
        case "csv":
        case "print":
          await output(action, action === "csv" ? msg.text : msg.html);
          break;
        case "api": {
          if (
            typeof path !== "string" ||
            typeof method !== "string" ||
            !routes.has(method + " " + path) ||
            (data !== undefined &&
              (data === null ||
                typeof data !== "object" ||
                Array.isArray(data))) ||
            (method !== "GET" &&
              (typeof key !== "string" || !/^[\w.-]{8,100}$/.test(key))) ||
            (/^(auth|health)\//.test(path) &&
              !["auth/password", "auth/logout"].includes(path)) ||
            (path === "pos/validate" && data?.wholesale !== true) ||
            (["pos/checkout", "pos/qr"].includes(path) &&
              !wholesale.current.has(data?.sale_id))
          )
            throw Error("ไม่รองรับรายการนี้บนมือถือ");
          const result = (await session.management(
            branch.branch_id,
            path,
            method,
            data,
            key,
          )) as { id?: string; sale?: { id: string; wholesale_id?: string } };
          if (path === "wholesale/orders" && method === "POST" && result?.id)
            wholesale.current.add(result.id);
          if (
            path === "pos/receipt" &&
            result?.sale?.wholesale_id &&
            typeof result.sale.id === "string"
          )
            wholesale.current.add(result.sale.id);
          value = result;
          break;
        }
        default:
          return;
      }
      reply({ id, value });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // A request can outlive this screen. It must not end a later session.
        if (mounted.current) exit(sessionEnded);
        return;
      }
      reply({
        id,
        ...(e instanceof ApiError
          ? { status: e.status, error: e.details }
          : { error: e instanceof Error ? e.message : "ทำรายการไม่สำเร็จ" }),
      });
    }
  }
  return (
    <View style={{ flex: 1 }}>
      <Pressable
        accessibilityRole="button"
        onPress={close}
        style={{ backgroundColor: "#075e57", padding: 12 }}
      >
        <Text style={{ color: "white", fontWeight: "600" }}>
          ‹ กลับเมนูบริหารร้าน · {branch.code}
        </Text>
      </Pressable>
      <Frame receive={receive} />
      <Modal visible={camera} onRequestClose={() => finish()}>
        <SafeAreaView style={{ flex: 1, backgroundColor: "#092d32" }}>
          {/* Keeps manual entry above the iOS keyboard while the camera is open. */}
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === "ios" ? "padding" : undefined}
          >
            <Text style={{ padding: 20, color: "white" }}>
              วางบาร์โค้ดให้อยู่กลางภาพ
            </Text>
            {camera && scanning && (
              <CameraView
                style={{ flex: 1 }}
                facing="back"
                enableTorch={torch}
                barcodeScannerSettings={{
                  barcodeTypes: [
                    "ean13",
                    "ean8",
                    "upc_a",
                    "upc_e",
                    "code128",
                    "code39",
                    "itf14",
                    "codabar",
                    "code93",
                    "qr",
                    "datamatrix",
                  ],
                }}
                onBarcodeScanned={({ data }) => {
                  if (pending.current) {
                    Vibration.vibrate(80);
                    finish(data);
                  }
                }}
                onMountError={() => {
                  scan(false);
                  Alert.alert(
                    "เปิดกล้องไม่ได้",
                    "ตรวจสอบสิทธิ์กล้อง หรือลองกรอกบาร์โค้ดเอง",
                  );
                }}
              />
            )}
            <View style={{ padding: 20, gap: 12 }}>
              {scanning && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setTorch(!torch)}
                >
                  <Text style={{ color: "white", padding: 12 }}>
                    {torch ? "ปิดไฟฉาย" : "เปิดไฟฉาย"}
                  </Text>
                </Pressable>
              )}
              {!scanning && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void openCamera()}
                  style={{
                    backgroundColor: "#087e73",
                    padding: 14,
                    borderRadius: 10,
                  }}
                >
                  <Text
                    style={{
                      color: "white",
                      textAlign: "center",
                      fontWeight: "600",
                    }}
                  >
                    เปิดกล้องสแกนบาร์โค้ด
                  </Text>
                </Pressable>
              )}
              {!!note && (
                <Text accessibilityRole="alert" style={{ color: "white" }}>
                  {note}
                </Text>
              )}
              <TextInput
                accessibilityLabel="รหัสบาร์โค้ดด้วยตนเอง"
                placeholder="หรือกรอกรหัสบาร์โค้ด"
                value={manual}
                onChangeText={setManual}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={160}
                style={{
                  backgroundColor: "white",
                  color: "#103634",
                  borderRadius: 10,
                  padding: 14,
                  fontSize: 16,
                }}
              />
              <Pressable
                accessibilityRole="button"
                disabled={!manual.trim()}
                onPress={() => finish(manual)}
                style={{
                  backgroundColor: "#087e73",
                  opacity: manual.trim() ? 1 : 0.45,
                  padding: 14,
                  borderRadius: 10,
                }}
              >
                <Text
                  style={{
                    color: "white",
                    textAlign: "center",
                    fontWeight: "600",
                  }}
                >
                  ใช้รหัสนี้
                </Text>
              </Pressable>
            </View>
            <Pressable accessibilityRole="button" onPress={() => finish()}>
              <Text style={{ color: "white", textAlign: "center", padding: 20 }}>
                ยกเลิก
              </Text>
            </Pressable>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>
    </View>
  );
}
