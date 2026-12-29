import SmartScanner from "./SmartScanner";
import Management from "./Management";
import bundle from "./management.json";
import { useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
  ApiError,
  login,
  organization,
  sessionEnded,
  type Branch,
  type Category,
  type Draft,
  type Product,
  type Session,
} from "./api";
import { recallOrganization, rememberOrganization } from "./storage";

// The second half of a double tap must not reach the control that takes the
// place of the tapped one.
const SCREEN_SETTLE_MS = 600;

function Button({
  label,
  onPress,
  light = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  light?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        light && s.light,
        { opacity: pressed || disabled ? 0.55 : 1 },
      ]}
    >
      <Text
        style={{
          color: light ? "#075f57" : "white",
          fontWeight: "700",
          fontSize: 16,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Field({
  label,
  value,
  change,
  secret,
  submit,
}: {
  label: string;
  value: string;
  change: (text: string) => void;
  secret?: boolean;
  submit?: () => void;
}) {
  return (
    <View style={{ gap: 5 }}>
      <Text style={s.caption}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        style={s.field}
        value={value}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={secret}
        onChangeText={change}
        onSubmitEditing={submit}
        maxLength={secret ? 72 : 160}
      />
    </View>
  );
}

const blank: Draft = {
  name: "",
  sku: "",
  base_unit: "",
  category_id: "",
  medicine: false,
};

export default function App() {
  const [org, setOrg] = useState(() => organization || recallOrganization());
  const [subject, setSubject] = useState("");
  const [password, setPassword] = useState("");
  const [session, setSession] = useState<Session>();
  const [smart, setSmart] = useState(false);
  const [manage, openManagement] = useState(false);
  const [initialModule, selectModule] = useState("");
  const [workspace, selectWorkspace] = useState("");
  const [branch, setBranch] = useState<Branch>();
  const [rows, setRows] = useState<Product[]>([]);
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [categories, setCategories] = useState<Category[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const latestSearch = useRef(0);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  const screen = !session
    ? "login"
    : !branch
      ? "branch"
      : smart
        ? "smart"
        : manage
          ? "manage"
          : draft
            ? "draft"
            : "home";
  const [settledScreen, setSettledScreen] = useState(screen);
  useEffect(() => {
    const timer = setTimeout(() => setSettledScreen(screen), SCREEN_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [screen]);
  const locked = busy || settledScreen !== screen;

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (e) {
      if (!endExpiredSession(e)) setError(messageOf(e));
      top();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const messageOf = (e: unknown) =>
    e instanceof Error ? e.message : "ทำรายการไม่สำเร็จ";
  function endSession(reason = "") {
    resetCatalog();
    setSession(undefined);
    setError(reason);
  }
  function endExpiredSession(e: unknown) {
    if (!session || !(e instanceof ApiError) || e.status !== 401) return false;
    endSession(sessionEnded);
    return true;
  }
  function cancelSearch() {
    latestSearch.current++;
    setSearching(false);
    setSearchError("");
  }
  function resetCatalog() {
    cancelSearch();
    setRows([]);
    setQuery("");
    setApplied("");
    setSmart(false);
    openManagement(false);
    selectModule("");
    selectWorkspace("");
    setBranch(undefined);
    setDraft(undefined);
    setCategories([]);
    setNotice("");
    setError("");
    top();
  }
  function signIn() {
    void run(async () => {
      const next = await login(org.trim(), subject.trim(), password);
      rememberOrganization(org.trim());
      setPassword("");
      setSession(next);
      top();
    });
  }
  // The quick list loads in the background so that the launcher stays usable on
  // a slow network. Only the newest search may update the screen.
  async function search(term: string, selected = branch!, more = false) {
    const current = ++latestSearch.current;
    setSearching(true);
    setLoadingMore(more);
    setSearchError("");
    setError("");
    setNotice("");
    try {
      const result = await session!.products(
        selected.branch_id,
        term,
        more ? rows.length : 0,
      );
      if (current !== latestSearch.current) return;
      setApplied(term);
      setRows(more ? [...rows, ...result] : result);
      setHasMore(result.length === 30);
    } catch (e) {
      if (current === latestSearch.current && !endExpiredSession(e))
        setSearchError(messageOf(e));
    } finally {
      if (current === latestSearch.current) setSearching(false);
    }
  }
  const [hasMore, setHasMore] = useState(false);
  const refresh = () => void search(query.trim());
  const canCreate = session?.permissions.some(
    (p) => p === "*" || p === "catalog",
  );
  const canRead = session?.permissions.some((p) => p === "*" || p === "read");
  const spaces = bundle.workspaces.filter(w => w.scopes.some(scope =>
    session?.permissions.some(p => p === "*" || p === scope)
  ));
  const activeWorkspace = spaces.find(w => w.id === workspace) ??
    (session?.permissions.some(p => p === "*" || p === "pos") ? undefined : spaces.find(w => w.id === "central")) ?? spaces[0];
  const modules = bundle.modules.filter(({ scope, path }) =>
    activeWorkspace?.paths.includes(path) &&
    session?.permissions.some((p) => p === "*" || p === scope),
  );
  function launch(path: string) {
    selectModule(path);
    openManagement(true);
  }
  function save() {
    if (!draft || !branch || !session) return;
    void run(async () => {
      const product = await session.create(branch.branch_id, {
        ...draft,
        name: draft.name.trim(),
        sku: draft.sku.trim(),
        base_unit: draft.base_unit.trim(),
        barcode: draft.barcode?.trim() || undefined,
      });
      cancelSearch();
      setDraft(undefined);
      setRows([product]);
      setHasMore(false);
      setQuery(product.sku);
      setApplied(product.sku);
      setNotice("บันทึกสินค้าแล้ว");
      top();
    });
  }
  // Shown where the user tapped: above the list for a search, below it for more.
  const searchStatus = searching ? (
    <Text style={s.caption}>กำลังค้นหา…</Text>
  ) : searchError ? (
    <Text accessibilityRole="alert" style={s.error}>
      {searchError}
    </Text>
  ) : (
    !rows.length && <Text style={s.caption}>ไม่พบสินค้า</Text>
  );
  if (smart && session && branch)
    return (
      <SafeAreaProvider>
        <SafeAreaView
          style={s.root}
          pointerEvents={locked ? "none" : "auto"}
        >
          <SmartScanner
            session={session}
            branch={branch}
            close={() => {
              setSmart(false);
              if (canRead) refresh();
            }}
            exit={endSession}
          />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  if (manage && session && branch)
    return (
      <SafeAreaProvider>
        <SafeAreaView
          style={s.root}
          pointerEvents={locked ? "none" : "auto"}
        >
          <Management
            key={branch.branch_id}
            session={session}
            branch={branch}
            initialModule={initialModule}
              initialWorkspace={activeWorkspace?.id ?? "pharmacy"}
            switchTo={(b) => {
              cancelSearch();
              setRows([]);
              setQuery("");
              setApplied("");
              setBranch(b);
            }}
            close={(reason = "") => {
              openManagement(false);
              if (canRead) refresh();
              setError(reason); // Comes last, because `refresh` clears it.
            }}
            exit={(reason) => {
              endSession(reason);
              if (!reason) setSubject("");
            }}
          />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  return (
    <SafeAreaProvider>
      <SafeAreaView style={s.root}>
        <ScrollView
          ref={scroll}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={s.content}
        >
          <View style={s.row} pointerEvents={locked ? "none" : "auto"}>
            <Text style={s.brand}>✚ PharmaOS</Text>
            {session && (
              <Button
                light
                label="ออกทุกเครื่อง"
                disabled={busy}
                onPress={() =>
                  run(async () => {
                    try {
                      await session.logout();
                    } catch {
                      throw new Error(
                        "ออกจากเครื่องนี้แล้ว แต่ยืนยันการยกเลิกเซสชันบนเซิร์ฟเวอร์ไม่ได้",
                      );
                    } finally {
                      endSession();
                      setSubject("");
                    }
                  })
                }
              />
            )}
          </View>
          <View
            pointerEvents={locked ? "none" : "auto"}
            accessibilityState={{ busy }}
            style={s.stack}
          >
            {branch && (
              <View style={s.row}>
                <Text style={[s.caption, { flex: 1 }]}>
                  {branch.code} · {branch.name}
                </Text>
                {!draft && (
                  <Button light label="เปลี่ยนสาขา" onPress={resetCatalog} />
                )}
              </View>
            )}
            <Text style={s.title}>
              {!session
                ? "เข้าสู่ระบบ"
                : !branch
                  ? "เลือกสาขา"
                  : draft
                    ? "เพิ่มสินค้า"
                    : "บริหารร้าน"}
            </Text>
            {!!error && (
              <Text accessibilityRole="alert" style={s.error}>
                {error}
              </Text>
            )}
            {!!notice && <Text style={s.success}>{notice}</Text>}
            {busy && <Text style={s.caption}>กำลังดำเนินการ…</Text>}
            {!session ? (
              <View style={s.card}>
                <Field label="รหัสองค์กร" value={org} change={setOrg} />
                <Field label="ชื่อผู้ใช้" value={subject} change={setSubject} />
                <Field
                  label="รหัสผ่าน"
                  value={password}
                  change={setPassword}
                  secret
                  submit={signIn}
                />
                <Button
                  label="เข้าสู่ระบบ"
                  onPress={signIn}
                  disabled={!org.trim() || !subject.trim() || !password}
                />
              </View>
            ) : !branch ? (
              <>
                {!session.branches.length && <Text>ยังไม่ได้รับสิทธิ์สาขา</Text>}
                {session.branches.map((b) => (
                  <Button
                    key={b.branch_id}
                    label={b.code + " · " + b.name}
                    onPress={() => {
                      setBranch(b);
                      if (canRead) void search("", b);
                    }}
                  />
                ))}
                <Button
                  light
                  label="รีเฟรชสิทธิ์และสาขา"
                  onPress={() =>
                    void run(async () => {
                      const profile = await session.refreshProfile();
                      setSession({ ...session, ...profile, profile });
                      setNotice("อัปเดตสิทธิ์และสาขาแล้ว");
                    })
                  }
                />
              </>
            ) : draft ? (
              <View style={s.card}>
                <Field
                  label="SKU"
                  value={draft.sku}
                  change={(sku) => setDraft({ ...draft, sku })}
                />
                <Field
                  label="ชื่อสินค้า"
                  value={draft.name}
                  change={(name) => setDraft({ ...draft, name })}
                />
                <Field
                  label="หน่วยฐาน"
                  value={draft.base_unit}
                  change={(base_unit) => setDraft({ ...draft, base_unit })}
                />
                <Field
                  label="บาร์โค้ด (ถ้ามี)"
                  value={draft.barcode ?? ""}
                  change={(barcode) => setDraft({ ...draft, barcode })}
                />
                <View style={s.row}>
                  <Text style={s.caption}>เป็นยา</Text>
                  <Switch
                    accessibilityLabel="เป็นยา"
                    value={draft.medicine}
                    onValueChange={(medicine) =>
                      setDraft({ ...draft, medicine })
                    }
                  />
                </View>
                <Text style={s.caption}>หมวดหมู่</Text>
                <View style={s.wrap}>
                  {categories.map((c) => (
                    <Button
                      key={c.id}
                      light={draft.category_id !== c.id}
                      label={c.name}
                      onPress={() => setDraft({ ...draft, category_id: c.id })}
                    />
                  ))}
                </View>
                <Button
                  label="บันทึกสินค้า"
                  onPress={save}
                  disabled={
                    busy ||
                    !draft.name.trim() ||
                    !draft.sku.trim() ||
                    !draft.base_unit.trim() ||
                    !draft.category_id
                  }
                />
                <Button
                  light
                  label="ยกเลิก"
                  onPress={() => {
                    setDraft(undefined);
                    setError("");
                    top();
                  }}
                />
              </View>
            ) : (
              <>
                <Button
                  label="เปิดภาพรวมพื้นที่ทำงาน"
                  onPress={() => launch("")}
                  disabled={!canRead}
                />
                {!canRead && (
                  <Text style={s.error}>
                    บัญชีนี้ไม่มีสิทธิ์ read ที่ Web ต้องใช้สำหรับเปิดพื้นที่ทำงาน กรุณาติดต่อผู้ดูแลระบบ
                  </Text>
                )}
                <Text style={s.title}>พื้นที่ทำงาน</Text>
                <View style={s.wrap}>
                  {spaces.map(w => <Button key={w.id} label={w.label} light={activeWorkspace?.id !== w.id} onPress={() => selectWorkspace(w.id)} />)}
                </View>
                {bundle.groups.map(g => {
                  const listed = modules.filter(m => g.paths.includes(m.path));
                  if (!listed.length) return null;
                  return <View key={g.label} style={{gap: 8}}>
                    <Text style={s.caption}>{activeWorkspace?.id === "pharmacy" && g.label === "ขายส่งและกระจายสินค้า" ? "ลูกค้า" : g.label}</Text>
                    <View style={s.moduleGrid}>
                  {listed.map(({ path, label }) => (
                    <Pressable
                      key={path}
                      accessibilityRole="button"
                      accessibilityLabel={"เปิดโมดูล " + label}
                      disabled={!canRead}
                      onPress={() => launch(path)}
                      style={s.moduleCard}
                    >
                      <Text style={s.name}>{label}</Text>
                      <Text style={s.caption}>เปิด ›</Text>
                    </Pressable>
                  ))}
                    </View>
                  </View>;
                })}
                {canRead && (
                  <>
                    <Button
                      label="สแกนสินค้าอัจฉริยะ"
                      onPress={() => setSmart(true)}
                    />
                    <Text style={s.title}>ค้นหาสินค้าด่วน</Text>
                    <Field
                      label="ค้นหาชื่อสินค้า สารสำคัญ หรือ SKU"
                      value={query}
                      change={setQuery}
                      submit={refresh}
                    />
                    <View style={s.wrap}>
                      <Button label="ค้นหา" onPress={refresh} />
                      <Button light label="รีเฟรช" onPress={refresh} />
                      {canCreate && (
                        <Button
                          label="+ เพิ่มสินค้า"
                          onPress={() =>
                            run(async () => {
                              const list = await session.categories(
                                branch.branch_id,
                              );
                              if (!list.length)
                                throw new Error("กรุณาเพิ่มหมวดหมู่ในระบบก่อน");
                              setCategories(list);
                              setDraft(blank);
                              top();
                            })
                          }
                        />
                      )}
                    </View>
                    {!loadingMore && searchStatus}
                    {rows.map((p) => (
                      <View key={p.id} style={s.item}>
                        <Text style={s.name}>{p.name}</Text>
                        <Text style={s.caption}>
                          {p.sku} · {p.base_unit}
                          {p.medicine ? "  ·  ยา" : ""}
                        </Text>
                      </View>
                    ))}
                    {loadingMore && searchStatus}
                    {hasMore && !!rows.length && (
                      <Button
                        light
                        label="โหลดเพิ่ม"
                        disabled={searching}
                        onPress={() => void search(applied, branch, true)}
                      />
                    )}
                  </>
                )}
              </>
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#f2f7f6" },
  content: {
    width: "100%",
    maxWidth: 620,
    alignSelf: "center",
    padding: 18,
    paddingBottom: 56,
    gap: 24,
  },
  brand: { color: "#00665a", fontSize: 21, fontWeight: "800" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  moduleGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  moduleCard: {
    flexBasis: "46%",
    flexGrow: 1,
    minHeight: 76,
    backgroundColor: "white",
    borderRadius: 12,
    padding: 12,
    justifyContent: "space-between",
    gap: 6,
    borderWidth: 1,
    borderColor: "#dceeea",
  },
  stack: { gap: 13 },
  title: { fontSize: 27, fontWeight: "700", color: "#103634" },
  card: { backgroundColor: "white", padding: 18, gap: 16, borderRadius: 18 },
  item: { backgroundColor: "white", padding: 16, gap: 4, borderRadius: 12 },
  name: { fontSize: 18, color: "#103634", fontWeight: "600" },
  caption: { color: "#405e5b", fontSize: 15 },
  field: {
    borderWidth: 1,
    borderColor: "#a3beba",
    backgroundColor: "white",
    padding: 12,
    borderRadius: 10,
    fontSize: 16,
    color: "#103634",
  },
  button: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 46,
    borderRadius: 10,
    backgroundColor: "#00665a",
    alignItems: "center",
    justifyContent: "center",
  },
  light: { backgroundColor: "#dceeea" },
  success: { color: "#00665a", fontSize: 16 },
  error: { color: "#962e21", fontSize: 16 },
});
