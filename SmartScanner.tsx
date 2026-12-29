import { createScanGate, symbology } from "./scanGate";
import { useEffect, useRef, useState } from "react";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeType,
} from "expo-camera";
import { randomUUID } from "expo-crypto";
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  Vibration,
  View,
} from "react-native";
import { useBack } from "./back";
import {
  ApiError,
  sessionEnded,
  type Branch,
  type Category,
  type Session,
} from "./api";

type Row = Record<string, string>;
type Result = {
  found: boolean;
  barcode: string;
  product?: Row;
  stock?: Row[];
  stock_truncated?: boolean;
  prices_visible?: boolean;
  units?: Row[];
  prices?: Row[];
  attributes?: Row[];
  images?: Row[];
};
type Side = "front" | "back" | "side";
const types: BarcodeType[] = [
  "ean13",
  "ean8",
  "upc_a",
  "upc_e",
  "code128",
  "code39",
  "qr",
  "datamatrix",
];
const labels: Record<string, string> = {
  brand: "แบรนด์",
  manufacturer: "ผู้ผลิต",
  country_of_origin: "ประเทศผู้ผลิต",
  package_size: "ขนาดบรรจุ",
  ingredients: "ส่วนประกอบบนฉลาก",
  usage: "วิธีใช้บนฉลาก",
  warnings: "คำเตือนบนฉลาก",
};
const sides: Side[] = ["front", "back", "side"];
const sideNames = { front: "ด้านหน้า", back: "ด้านหลัง", side: "ด้านข้าง" };
function Btn({
  label,
  action,
  disabled = false,
  danger = false,
}: {
  label: string;
  action: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      style={[
        s.button,
        danger && { backgroundColor: "#a32b21" },
        disabled && { opacity: 0.5 },
      ]}
      onPress={action}
    >
      <Text style={s.white}>{label}</Text>
    </Pressable>
  );
}
function Input({
  label,
  value,
  change,
  limit = 160,
}: {
  label: string;
  value: string;
  change: (v: string) => void;
  limit?: number;
}) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={s.text}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        style={s.input}
        value={value}
        onChangeText={change}
        autoCorrect={false}
        autoCapitalize="none"
        maxLength={limit}
      />
    </View>
  );
}
export default function SmartScanner({
  session,
  branch,
  close,
  exit,
}: {
  session: Session;
  branch: Branch;
  close: () => void;
  exit: (reason: string) => void;
}) {
  const [permission, ask] = useCameraPermissions();
  const [camera, setCamera] = useState(false),
    [torch, setTorch] = useState(false),
    [continuous, setContinuous] = useState(false);
  const [code, setCode] = useState(""),
    [type, setType] = useState("manual"),
    [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [register, setRegister] = useState(false);
  const [cats, setCats] = useState<Category[]>([]),
    [category, setCategory] = useState("");
  const [sku, setSku] = useState(""),
    [name, setName] = useState(""),
    [unit, setUnit] = useState(""),
    [medicine, setMedicine] = useState(false);
  const [meta, setMeta] = useState<Record<string, string>>({}),
    [photos, setPhotos] = useState<Partial<Record<Side, string>>>({});
  const [side, setSide] = useState<Side>(),
    [ready, setReady] = useState(false),
    [pictureSize, setPictureSize] = useState<string>(),
    [history, setHistory] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  const [link,setLink]=useState(false);
  const [linkSearch,setLinkSearch]=useState("");
  const [linkProducts,setLinkProducts]=useState<Row[]>([]);
  const [linkProduct,setLinkProduct]=useState<Row>();
  const [linkUnits,setLinkUnits]=useState<Row[]>([]);
  const [linkUnit,setLinkUnit]=useState("");
  const [linkPackage,setLinkPackage]=useState(false);
  const [packageName,setPackageName]=useState("");
  const [packageFactor,setPackageFactor]=useState("1");
  const [linkReview,setLinkReview]=useState(false);

  const [leaving, setLeaving] = useState(false);
  const [suggestions, setSuggestions] =
    useState<Record<string, string | null>>();
  const ref = useRef<CameraView>(null),
    lock = useRef(false),
    gate = useRef(createScanGate()),
    retry = useRef({ body: "", key: "" }),
    scroll = useRef<React.ComponentRef<typeof ScrollView>>(null),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Messages and the camera are at the top. The registration form is longer
  // than the screen, so its lower buttons would seem to do nothing.
  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  // The form replaces the scan controls, so both are read from the start.
  useEffect(() => top(), [register, link]);
  const unsaved =
    (register &&
      (sku !== code ||
        !!category ||
        medicine ||
        [name, unit, ...Object.values(meta)].some((v) => v.trim()) ||
        Object.values(photos).some(Boolean))) ||
    (link && (!!linkProduct || !!linkSearch.trim()));
  const leave = () => (unsaved ? setLeaving(true) : close());
  useBack(() => {
    if (camera) {
      setCamera(false);
      setSide(undefined);
    } else if (leaving && unsaved) setLeaving(false);
    else if (!saving) {
      leave();
      top(); // The question is at the top of the form.
    }
  });
  const canCreate = session.permissions.some(
    (p) => p === "*" || p === "catalog",
  );
  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // A request can outlive this screen. It must not end a later session.
        if (mounted.current) exit(sessionEnded);
        return;
      }
      setError(e instanceof Error ? e.message : "ทำรายการไม่สำเร็จ");
      top();
    } finally {
      lock.current = false;
      setBusy(false);
      setSaving(false);
    }
  }
  async function lookup(raw: string, kind: string, scanned = false) {
    const barcode = raw.trim();
    if (!barcode || lock.current || (scanned && !gate.current.accept(barcode)))
      return;
    setCode(barcode);
    setType(kind);
    setResult(undefined);
    setRegister(false);
    setLink(false);
    if (!continuous) setCamera(false);
    if (scanned) Vibration.vibrate(80);
    await run(async () => {
      const next = (await session
        .management(
          branch.branch_id,
          "products/scan",
          "GET",
          { barcode, type: kind },
          randomUUID(),
        )
        .catch((e) => {
          // The camera ignores a code it has just reported. A network or server
          // fault must not leave that label unscannable; a rejected code stays so.
          const refused =
            e instanceof ApiError && e.status !== 429 && e.status < 500;
          if (scanned && !refused) gate.current.release();
          throw e;
        })) as Result;
      setResult(next);
      setHistory((h) =>
        [barcode + " · " + (next.product?.name ?? "ไม่พบสินค้า"), ...h].slice(
          0,
          25,
        ),
      );
      if (!next.found) setCamera(false);
    });
  }
  async function openCamera(photo?: Side) {
    if (lock.current) return;
    try {
      const granted = permission?.granted || (await ask()).granted;
      if (!granted) {
        setError("ไม่ได้รับสิทธิ์กล้อง กรุณาเปิดใน Settings หรือกรอกบาร์โค้ดเอง");
        return;
      }
      setError("");
      setSide(photo);
      setReady(false);
      gate.current.reset();
      setPictureSize(undefined);
      setCamera(true);
    } catch {
      setError("เปิดกล้องไม่ได้");
    } finally {
      top();
    }
  }
  function capture() {
    void run(async () => {
      if (!side || !ref.current || !ready) return;
      const pic = await ref.current.takePictureAsync({
        quality: 0.12,
        base64: true,
      });
      if (!pic?.base64 || pic.base64.length > 25000)
        throw Error("รูปใหญ่เกินกำหนด ลองถ่ายใหม่หรือเลือกความละเอียดต่ำ");
      setPhotos((p) => ({ ...p, [side]: pic.base64 }));
      setSuggestions(undefined);
      setCamera(false);
      setSide(undefined);
      setReview(false);
    });
  }
  function begin() {
    void run(async () => {
      setCamera(false);
      setCats(await session.categories(branch.branch_id));
      setCategory("");
      setSku(code);
      setName("");
      setUnit("");
      setMedicine(false);
      setMeta({});
      setPhotos({});
      setSuggestions(undefined);
      setReview(false);
      setLeaving(false);
      setRegister(true);
    });
  }
  function searchLink(){
    void run(async()=>{
      const rows=await session.management(branch.branch_id,"products","GET",{q:linkSearch.trim()||undefined,limit:30},randomUUID()) as Row[];
      setLinkProducts(rows);
    });
  }
  function chooseLink(product:Row){
    void run(async()=>{
      const units=await session.management(branch.branch_id,"workspace/units","GET",{},randomUUID()) as Row[];
      setLinkProduct(product);setLinkUnits(units.filter(u=>u.product_id===product.id));
      setLinkUnit("");setLinkReview(false);
      // A pack typed for another product must not be linked to this one.
      setLinkPackage(false);setPackageName("");setPackageFactor("1");
    });
  }
  function saveLink(){
    if(!linkProduct||!linkReview)return;
    void run(async()=>{
      const body={barcode:code,type,product_id:linkProduct.id,...(linkPackage?{unit:packageName.trim(),factor:packageFactor.trim()}:{unit_id:linkUnit})};
      const fingerprint=JSON.stringify(body);
      if(retry.current.body!==fingerprint)retry.current={body:fingerprint,key:randomUUID()};
      // Linking a barcode is a write, just like registering a product. Keep
      // the screen open until the outcome is known; re-use the retry key.
      setSaving(true);
      await session.management(branch.branch_id,"products/link-barcode","POST",body,retry.current.key);
      setSaving(false);
      setLink(false);
      setLeaving(false);
      setResult(undefined);
      setResult(await session.management(branch.branch_id,"products/scan","GET",{barcode:code,type},randomUUID()) as Result);
    });
  }
  function recognize() {
    void run(async () => {
      const payload = {
        photos: Object.entries(photos)
          .filter(([, jpeg]) => !!jpeg)
          .map(([side, jpeg]) => ({ side, jpeg })),
      };
      const reply = (await session.management(
        branch.branch_id,
        "products/recognize",
        "POST",
        payload,
        randomUUID(),
      )) as { suggestions: Record<string, string | null> };
      setSuggestions(reply.suggestions);
      setReview(false);
    });
  }
  function save() {
    void run(async () => {
      const body = {
        barcode: code,
        type,
        sku: sku.trim(),
        name: name.trim(),
        base_unit: unit.trim(),
        category_id: category,
        medicine,
        metadata: Object.fromEntries(
          Object.entries(meta)
            .filter(([, v]) => v.trim())
            .map(([k, v]) => [k, v.trim()]),
        ),
        photos: Object.entries(photos)
          .filter(([, jpeg]) => !!jpeg)
          .map(([side, jpeg]) => ({ side, jpeg })),
      };
      const fingerprint = JSON.stringify(body);
      if (retry.current.body !== fingerprint)
        retry.current = { body: fingerprint, key: randomUUID() };
      // Until the reply arrives nobody knows whether the product was stored, so
      // this is the only request that keeps the user here.
      setSaving(true);
      await session.management(
        branch.branch_id,
        "products/scan-register",
        "POST",
        body,
        retry.current.key,
      );
      setSaving(false);
      setRegister(false);
      setResult(undefined);
      const next = (await session.management(
        branch.branch_id,
        "products/scan",
        "GET",
        { barcode: code, type },
        randomUUID(),
      )) as Result;
      setResult(next);
    });
  }
  return (
    <ScrollView
      ref={scroll}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={s.page}
    >
      <Btn
        label="‹ กลับเมนู"
        action={leave}
        disabled={saving}
      />
      {leaving && unsaved && (
        <View style={s.card}>
          <Text accessibilityRole="alert" style={{ color: "#a32b21" }}>
            ยังไม่ได้บันทึกสินค้านี้ ถ้ากลับเมนูตอนนี้ ข้อมูลที่กรอกจะหาย
          </Text>
          <Btn label="กรอกต่อ" action={() => setLeaving(false)} />
          <Btn
            danger
            label="ทิ้งข้อมูลแล้วกลับเมนู"
            action={close}
            disabled={saving}
          />
        </View>
      )}
      <Text style={s.title}>สแกนสินค้า</Text>
      <Text style={s.text}>
        {branch.code} · {branch.name}
      </Text>
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: "#a32b21" }}>
          {error}
        </Text>
      )}
      {busy && <Text style={s.text}>กำลังดำเนินการ…</Text>}
      {camera && (
        <View style={{ gap: 8 }}>
          <CameraView
            ref={ref}
            style={{ height: 300 }}
            facing="back"
            enableTorch={torch}
            onCameraReady={() => {
              setReady(true);
              if (side)
                void ref.current
                  ?.getAvailablePictureSizesAsync()
                  .then((sizes) => {
                    const rank = (v: string) =>
                      v
                        .split("x")
                        .map(Number)
                        .reduce((a, b) => a * b, 1);
                    setPictureSize(
                      [...sizes]
                        .sort((a, b) => rank(a) - rank(b))
                        .find((v) => rank(v) >= 300000) ?? sizes[0],
                    );
                  })
                  .catch(() => {});
            }}
            pictureSize={pictureSize}
            barcodeScannerSettings={{ barcodeTypes: types }}
            onBarcodeScanned={
              side || busy
                ? undefined
                : ({ data, type }) =>
                    void lookup(data, symbology(data, type), true)
            }
            onMountError={() => {
              setCamera(false);
              setError("เปิดกล้องไม่สำเร็จ");
            }}
          />
          <Btn
            label={torch ? "ปิดไฟฉาย" : "เปิดไฟฉาย"}
            action={() => setTorch(!torch)}
          />
          {side && (
            <Btn
              label={"ถ่ายรูป " + sideNames[side]}
              action={capture}
              disabled={!ready || busy}
            />
          )}
          <Btn
            label="ปิดกล้อง"
            action={() => {
              setCamera(false);
              setSide(undefined);
            }}
            disabled={busy}
          />
        </View>
      )}
      {link&&<View style={s.card}>
        <Text style={s.title}>เชื่อมบาร์โค้ด {code}</Text>
        <Text>ตรวจผู้ผลิต ตัวยา ความแรง และขนาดบรรจุจริงก่อนเชื่อม รหัสเดิมยังใช้งานได้</Text>
        <Input label="ค้นหาสินค้าเดิม" value={linkSearch} change={setLinkSearch}/>
        <Btn label="ค้นหา" action={searchLink} disabled={busy}/>
        {linkProducts.map(p=><Btn key={p.id} label={p.name+" · "+p.sku} action={()=>chooseLink(p)} disabled={busy}/>)}
        {linkProduct&&<>
          <Text>เลือกแล้ว: {linkProduct.name}</Text>
          <View style={s.row}><Text>เพิ่มหน่วยบรรจุใหม่</Text><Switch value={linkPackage} onValueChange={v=>{setLinkPackage(v);setLinkReview(false)}}/></View>
          {linkPackage?<>
            <Input label="ชื่อหน่วยบรรจุ" value={packageName} change={v=>{setPackageName(v);setLinkReview(false)}}/>
            <Input label="จำนวนหน่วยฐานต่อหน่วยบรรจุ" value={packageFactor} change={v=>{setPackageFactor(v);setLinkReview(false)}}/>
          </>:linkUnits.map(u=><Btn key={u.id} label={(linkUnit===u.id?"✓ ":"")+u.unit+" × "+u.factor} action={()=>{setLinkUnit(u.id);setLinkReview(false)}} disabled={busy}/>)}
          <View style={s.row}><Text>ตรวจสอบสินค้าจริงแล้ว</Text><Switch value={linkReview} onValueChange={setLinkReview}/></View>
          <Btn label="ยืนยันเชื่อมบาร์โค้ด" action={saveLink} disabled={busy||!linkReview||(!linkPackage&&!linkUnit)||(linkPackage&&!packageName.trim())}/>
        </>}
        <Btn label="ยกเลิก" action={()=>{setLink(false);setLeaving(false)}} disabled={busy}/>
      </View>}
      {!register && !link && (
        <>
          <View style={s.row}>
            <Text style={s.text}>สแกนต่อเนื่อง (ต่างบาร์โค้ด)</Text>
            <Switch value={continuous} onValueChange={setContinuous} />
          </View>
          {!camera && (
            <Btn
              label="เปิดกล้องสแกน"
              action={() => void openCamera()}
              disabled={busy}
            />
          )}
          <Input
            label="กรอกบาร์โค้ด"
            value={code}
            change={(v) => {
              setCode(v);
              setResult(undefined);
            }}
          />
          <Btn
            label="ค้นหาบาร์โค้ด"
            action={() => void lookup(code, "manual")}
            disabled={busy || !code.trim()}
          />
          {result && !result.found && (
            <View style={s.card}>
              <Text style={s.title}>ไม่พบสินค้า</Text>
              <Text>{result.barcode}</Text>
              {canCreate && (
                <>
                  <Btn label="เชื่อมกับสินค้าเดิมหรือเพิ่มหน่วยบรรจุ" action={()=>{setLink(true);setLeaving(false);setLinkProduct(undefined);setLinkUnits([]);setLinkUnit("");setLinkReview(false);setLinkPackage(false);setPackageName("");setPackageFactor("1");setLinkSearch("");setLinkProducts([])}} disabled={busy}/>
                  <Btn label="ลงทะเบียนสินค้าใหม่" action={begin} disabled={busy} />
                </>
              )}
            </View>
          )}
          {result?.found && (
            <View style={s.card}>
              <Text style={s.title}>{result.product?.name}</Text>
              <Text>
                {result.barcode} · {result.product?.unit} ×{" "}
                {result.product?.factor}
              </Text>
              <Text>SKU: {result.product?.sku}</Text>
              {result.attributes?.map((a) => (
                <Text key={a.attribute}>
                  {labels[a.attribute] ?? a.attribute}: {a.value}
                </Text>
              ))}
              {result.images
                ?.filter((i) =>
                  /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(i.uri),
                )
                .map((i) => (
                  <Image
                    key={i.id}
                    source={{ uri: i.uri }}
                    style={{ width: "100%", height: 160 }}
                    resizeMode="contain"
                  />
                ))}
              <Text style={s.heading}>หน่วยและบาร์โค้ด</Text>
              {result.units?.map((u, i) => (
                <Text key={i}>
                  {u.unit} × {u.factor} · {u.barcode ?? "—"}
                </Text>
              ))}
              <Text style={s.heading}>ราคาเริ่มต้นสำหรับสต็อกที่จะรับ (THB)</Text>
              {result.prices?.length ? (
                result.prices.map((p, i) => (
                  <Text key={i}>
                    {p.code} ·{" "}
                    {result.units?.find((u) => u.id === p.unit_id)?.unit} ·{" "}
                    {p.price}
                  </Text>
                ))
              ) : (
                <Text>
                  {result.prices_visible ? "ยังไม่ได้กำหนดราคา" : "ไม่มีสิทธิ์ดูราคา"}
                </Text>
              )}
              <Text style={s.heading}>สต็อกในสาขานี้ (หน่วยฐาน)</Text>
              {result.stock?.length ? (
                result.stock.map((r, i) => (
                  <Text key={i}>
                    {r.warehouse} · LOT {r.lot} · หมดอายุ{" "}
                    {r.expires_on ?? "ไม่ทราบ"} · คงเหลือ {r.on_hand} · พร้อมใช้{" "}
                    {r.available}
                    {r.recalled ? " · เรียกคืน" : ""}
                  </Text>
                ))
              ) : (
                <Text>ไม่มีรายการสต็อกในสาขานี้</Text>
              )}
              {result.stock_truncated && (
                <Text>แสดง 200 รายการแรก กรุณาเปิดเมนูคลังเพื่อดูทั้งหมด</Text>
              )}
            </View>
          )}
          {history.length > 0 && (
            <View style={s.card}>
              <Text style={s.heading}>ประวัติรอบนี้</Text>
              {history.map((h, i) => (
                <Text key={i}>{h}</Text>
              ))}
            </View>
          )}
        </>
      )}
      {register && (
        <View style={s.card}>
          <Text style={s.title}>ลงทะเบียนสินค้า</Text>
          <Text>บาร์โค้ด: {code}</Text>
          <Input
            label="SKU"
            value={sku}
            change={(v) => {
              setSku(v);
              setReview(false);
            }}
          />
          <Input
            label="ชื่อสินค้า"
            value={name}
            change={(v) => {
              setName(v);
              setReview(false);
            }}
          />
          <Input
            label="หน่วยฐาน"
            value={unit}
            change={(v) => {
              setUnit(v);
              setReview(false);
            }}
          />
          <Text style={s.heading}>หมวดหมู่ (เลือกเอง)</Text>
          {cats.map((c) => (
            <Btn
              key={c.id}
              label={(category === c.id ? "✓ " : "") + c.name}
              action={() => {
                setCategory(c.id);
                setReview(false);
              }}
            />
          ))}
          <View style={s.row}>
            <Text>เป็นยา (ผู้มีหน้าที่ตรวจสอบ)</Text>
            <Switch
              value={medicine}
              disabled={
                !session.permissions.some((p) => p === "*" || p === "pharmacy")
              }
              onValueChange={(v) => {
                setMedicine(v);
                setReview(false);
              }}
            />
          </View>
          {Object.entries(labels).map(([k, label]) => (
            <Input
              key={k}
              label={label}
              value={meta[k] ?? ""}
              change={(v) => {
                setMeta((m) => ({ ...m, [k]: v }));
                setReview(false);
              }}
              limit={
                ["ingredients", "usage", "warnings"].includes(k) ? 2000 : 160
              }
            />
          ))}
          {sides.map((p) => (
            <View key={p} style={{ gap: 6 }}>
              {photos[p] && (
                <Image
                  source={{ uri: "data:image/jpeg;base64," + photos[p] }}
                  style={{ height: 130, width: "100%" }}
                  resizeMode="contain"
                />
              )}
              <Btn
                label={"ถ่ายรูป " + sideNames[p]}
                action={() => void openCamera(p)}
                disabled={busy}
              />
              {photos[p] && (
                <Btn
                  label="ลบรูป"
                  action={() => {
                    setPhotos((m) => ({ ...m, [p]: undefined }));
                    setSuggestions(undefined);
                    setReview(false);
                  }}
                />
              )}
            </View>
          ))}
          <Btn
            label="ส่งรูปฉลากไปยัง AI เพื่อแนะนำข้อมูล (ไม่บันทึกอัตโนมัติ)"
            action={recognize}
            disabled={busy || !Object.values(photos).some(Boolean)}
          />
          {suggestions && (
            <View style={{ gap: 8 }}>
              <Text style={s.heading}>ผลอ่านฉลากโดย AI — ต้องตรวจเอง</Text>
              {Object.entries(suggestions).map(([k, v]) => (
                <Text key={k}>
                  {labels[k] ?? k}: {v ?? "ไม่ทราบ"}
                </Text>
              ))}
              <Btn
                label="นำเฉพาะชื่อและรายละเอียดฉลากไปแก้ไข"
                action={() => {
                  if (suggestions.name && !name)
                    setName(suggestions.name.slice(0, 160));
                  setMeta((m) => ({
                    ...Object.fromEntries(
                      Object.entries(suggestions)
                        .filter(([k, v]) => k in labels && !!v)
                        .map(([k, v]) => [
                          k,
                          v!.slice(
                            0,
                            ["ingredients", "usage", "warnings"].includes(k)
                              ? 2000
                              : 160,
                          ),
                        ]),
                    ),
                    ...m,
                  }));
                  setReview(false);
                }}
              />
            </View>
          )}
          <Text>LOT และวันหมดอายุให้บันทึกตอนรับสินค้า ไม่ใช่ข้อมูลสินค้าหลัก</Text>
          <View style={s.row}>
            <Text style={{ flex: 1 }}>ตรวจสอบข้อมูลจากฉลากและหมวดหมู่แล้ว</Text>
            <Switch value={review} onValueChange={setReview} />
          </View>
          <Btn
            label="บันทึกสินค้า"
            action={save}
            disabled={
              busy ||
              !review ||
              !sku.trim() ||
              !name.trim() ||
              !unit.trim() ||
              !category
            }
          />
          <Btn
            label="ยกเลิก"
            action={() => {
              setRegister(false);
              setCamera(false);
              setSide(undefined);
            }}
            disabled={busy}
          />
        </View>
      )}
    </ScrollView>
  );
}
const s = StyleSheet.create({
  page: { padding: 16, gap: 14, paddingBottom: 50 },
  title: { fontSize: 24, fontWeight: "700", color: "#103634" },
  heading: { fontWeight: "700", color: "#075e57" },
  text: { color: "#103634" },
  white: { color: "white", fontWeight: "700", textAlign: "center" },
  button: { backgroundColor: "#075e57", padding: 14, borderRadius: 10 },
  input: {
    backgroundColor: "white",
    borderColor: "#a4beb7",
    borderWidth: 1,
    padding: 12,
    borderRadius: 8,
    color: "#103634",
  },
  card: { padding: 14, borderRadius: 12, backgroundColor: "white", gap: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
});
