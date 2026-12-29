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
import { useBack } from "./back";
import Frame, { output } from "./Frame";
import bundle from "./management.json";
import Confirm, { type Asked, type Question } from "./Confirm";
import Picker, { type Choice, type Picking } from "./Picker";
import { LARGEST_PAGE, type Row } from "./names";
import { createPages } from "./pages";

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
// The page stops waiting for an answer after 120 seconds. Give up earlier, so
// that an order is never sent after its form has reported a failure.
const REVIEW_LIMIT_MS = 90000;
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
  const [asked, setAsked] = useState<Asked>();
  const [picking, setPicking] = useState<Picking>();
  const unsaved = useRef(false);
  const reviewing = useRef(false);
  const sending = useRef(0);
  const leaving = useRef(false);
  const closeDialog = useRef<(() => void) | undefined>(undefined);
  const unanswered = useRef(new Set<string>());
  const lastQuestion = useRef<Promise<unknown>>(Promise.resolve());
  const [pages] = useState(() =>
    createPages({
      get: (path, data) => session.management(branch.branch_id, path, "GET", data, ""),
      can: (scope) => session.permissions.some((p) => p === "*" || p === scope),
      employee: session.profile.employee,
      user: session.profile.user,
      branches: session.branches,
    }),
  );
  // One question at a time. A second one replacing the first would change the
  // meaning of the button under the user's finger.
  function ask(question: Question, deadline?: number) {
    const show = () =>
      new Promise<"yes" | "no" | "late">((resolve) => {
        let settled = false;
        const settle = (result: "yes" | "no" | "late") => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          setAsked(undefined);
          resolve(result);
        };
        const timer =
          deadline === undefined ? undefined : setTimeout(() => settle("late"), deadline - Date.now());
        setAsked({ ...question, answer: (accepted) => settle(accepted ? "yes" : "no") });
      });
    const answer = lastQuestion.current.then(show);
    lastQuestion.current = answer;
    return answer;
  }
  async function leave() {
    if (leaving.current) return;
    leaving.current = true;
    const question = sending.current
      ? {
          title: "กำลังส่งรายการ",
          facts: [["ถ้าออกตอนนี้", "รายการอาจถูกบันทึกไปแล้ว ให้ตรวจในรายการก่อนทำซ้ำ"]] as [string, string][],
          confirm: "ออกเลย",
          cancel: "รอผลก่อน",
        }
      : unsaved.current && {
          title: "ข้อมูลที่กรอกยังไม่ได้บันทึก",
          confirm: "ออกโดยไม่บันทึก",
          cancel: "กลับไปกรอกต่อ",
        };
    const out = !question || (await ask({ ...question, danger: true })) === "yes";
    leaving.current = false;
    if (out) close();
  }
  // Closes the top dialog of the page, or goes back to the menu. The page asks
  // first when that dialog holds unsaved work, see `discard`.
  useBack(() => {
    if (reviewing.current) return; // The review is about to open.
    if (closeDialog.current && !sending.current) closeDialog.current();
    else void leave();
  });
  // Orders are shown in full before they are sent. Anything but a clear yes
  // leaves the form as it was, with the same idempotency key.
  async function reviewed(path: string, data: Row, key: string) {
    const deadline = Date.now() + REVIEW_LIMIT_MS;
    reviewing.current = true;
    try {
      const question = await pages.review(path, data, unanswered.current.has(key));
      const answer = question && (await ask(question, deadline));
      if (answer === "late") throw Error("หมดเวลาตรวจทาน ยังไม่ได้บันทึก กรุณากดยืนยันอีกครั้ง");
      if (answer === "no") throw Error("ยังไม่ได้บันทึก กดยืนยันอีกครั้งเมื่อพร้อม");
    } finally {
      reviewing.current = false;
    }
  }
  // Another sheet must not open over a review, or change the form behind it.
  function requireIdle() {
    if (reviewing.current || sending.current) throw Error("กำลังส่งรายการ กรุณารอสักครู่");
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
          requireIdle();
          value = await new Promise((resolve) => {
            pending.current = resolve;
            setManual("");
            setNote("");
            show(true);
          });
          break;
        case "pick": {
          if (picking) throw Error("กำลังเลือกรายการ");
          requireIdle();
          const offered = msg.choices as Choice[], partly = msg.partly === true;
          const choices = await pages.choices(offered, partly);
          requireIdle(); // The form may have been sent while the names were loading.
          value = await new Promise((resolve) => {
            setPicking({
              title: String(msg.title),
              selected: String(msg.selected),
              choices,
              partial: partly && offered.length >= LARGEST_PAGE,
              done: (value) => {
                setPicking(undefined);
                resolve(value === undefined ? value : { value, text: choices.find(([id]) => id === value)?.[1] });
              },
            });
          });
          break;
        }
        case "unsaved":
          unsaved.current = msg.open === true;
          break;
        case "dialog":
          closeDialog.current = msg.open === true ? () => reply({ id: "back" }) : undefined;
          break;
        case "discard":
          requireIdle();
          value =
            (await ask({
              title: "ข้อมูลที่กรอกยังไม่ได้บันทึก",
              confirm: "ปิดโดยไม่บันทึก",
              cancel: "กลับไปกรอกต่อ",
              danger: true,
            })) === "yes";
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
          const write = async () => {
            if (method === "POST") await reviewed(path, data, key);
            // A price check runs whenever a cart changes and stores nothing.
            const stores = path === "pos/validate" ? 0 : 1;
            sending.current += stores;
            return session
              .management(branch.branch_id, path, method, pages.tidy(path, data), key)
              .then((result) => {
                pages.stored(path);
                return result;
              })
              .catch((error) => {
                // Without a clear refusal the server may still have stored it.
                if (!(error instanceof ApiError) || error.status >= 500) unanswered.current.add(key);
                throw error;
              })
              .finally(() => (sending.current -= stores));
          };
          const result = (await (method === "GET" ? pages.read(path, data) : write())) as {
            id?: string;
            sale?: { id: string; wholesale_id?: string };
          };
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
        onPress={() => void leave()}
        style={{ backgroundColor: "#075e57", padding: 12 }}
      >
        <Text style={{ color: "white", fontWeight: "600" }}>
          ‹ กลับเมนูบริหารร้าน · {branch.code}
        </Text>
      </Pressable>
      <Frame receive={receive} />
      <Confirm asked={asked} />
      <Picker picking={picking} />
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
