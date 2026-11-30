import { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  Cpu,
  Eraser,
  FolderOpen,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  ActiveView,
  AiProviderPreset,
  DedupSettings,
  UpdateCheckResult,
  UpdateConfig,
  UserPreferences,
  VlmConfig,
  VlmTestResult,
} from '../types/api';

interface SettingsViewProps {
  preferences: UserPreferences;
  appVersion: string;
  updateResult: UpdateCheckResult | null;
  onSavePreferences: (next: UserPreferences) => Promise<void>;
  onOpenVlmModal: () => void;
  onOpenUpdateModal: () => void;
  onJumpView: (view: ActiveView) => void;
  onRefreshLibrary: () => Promise<void>;
}

const ACCENT_PRESETS = [
  { color: '#0066ff', label: 'Stitch 电光蓝' },
  { color: '#0071e3', label: 'Apple 深空蓝' },
  { color: '#059669', label: '翡翠生态绿' },
  { color: '#7c3aed', label: 'Studio 典雅紫' },
  { color: '#d97706', label: '琥珀暖金橙' },
];

const RENAME_TOKENS = [
  '{YYYYMMDD}',
  '{HHmmss}',
  '{地点}',
  '{人物}',
  '{图集}',
  '{大类}',
  '{小类}',
  '{相机}',
  '{序号}',
];

type SettingsSection =
  | 'all'
  | 'appearance'
  | 'ai'
  | 'organize'
  | 'clustering'
  | 'dedup'
  | 'privacy';

export function SettingsView({
  preferences,
  appVersion,
  updateResult,
  onSavePreferences,
  onOpenVlmModal,
  onOpenUpdateModal,
  onJumpView,
  onRefreshLibrary,
}: SettingsViewProps) {
  const [section, setSection] = useState<SettingsSection>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [draft, setDraft] = useState<UserPreferences>(preferences);
  const [lockedSources, setLockedSources] = useState(0);
  const [lockedAssets, setLockedAssets] = useState(0);

  const [vlmPresets, setVlmPresets] = useState<AiProviderPreset[]>([]);
  const [vlmCfg, setVlmCfg] = useState<VlmConfig | null>(null);
  const [vlmTest, setVlmTest] = useState<VlmTestResult | null>(null);

  const [dedupCfg, setDedupCfg] = useState<DedupSettings>({
    auto_dedup_after_scan: false,
    auto_scope: 'exact_only',
    delete_mode: 'trash',
  });
  const [updateCfg, setUpdateCfg] = useState<UpdateConfig | null>(null);

  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetTemplate, setNewPresetTemplate] = useState('{YYYYMMDD}_{人物}_{小类}_{序号}');
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  useEffect(() => {
    setDraft(preferences);
  }, [preferences]);

  useEffect(() => {
    void Promise.all([
      api.getUserPreferences(),
      api.getVlmPresets(),
      api.getVlmConfig(),
      api.getDedupSettings(),
      api.getVersion(),
    ]).then(([prefRes, pRes, cRes, dRes, vRes]) => {
      setDraft(prefRes.preferences);
      setLockedSources(prefRes.locked_sources_count ?? 0);
      setLockedAssets(prefRes.locked_assets_count ?? 0);
      setVlmPresets(pRes.presets);
      setVlmCfg(cRes);
      setDedupCfg(dRes);
      setUpdateCfg(vRes.update_config);
    });
  }, []);

  const showSection = (key: SettingsSection, keywords: string): boolean => {
    if (section !== 'all' && section !== key) return false;
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    return keywords.toLowerCase().includes(q);
  };

  const handleSaveAll = async () => {
    setSaving(true);
    setBanner(null);
    try {
      await onSavePreferences(draft);
      await api.saveDedupSettings(dedupCfg);
      if (vlmCfg) {
        await api.updateVlmConfig(vlmCfg);
      }
      if (updateCfg) {
        await api.saveUpdateConfig(updateCfg);
      }
      setBanner('所有 DIY 个性化设置、整理规则、AI 与去重策略均已持久化保存并立即生效。');
      await onRefreshLibrary();
    } catch (err) {
      setBanner(`保存设置失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = () => {
    setDraft({
      ...draft,
      theme_mode: 'light',
      accent_color: '#0066ff',
      density: 'standard',
      grid_thumb_size: 164,
      show_card_badges: true,
      show_donate_card: true,
      default_organize_mode: 'copy',
      default_junk_strategy: 'quarantine',
      materialize_event_albums: true,
      default_rename_template: '{YYYYMMDD}_{地点}_{小类}_{序号}',
      cluster_custom_enabled: false,
      cluster_max_gap_hours: 24,
      cluster_max_distance_km: 45,
      cluster_min_assets: 4,
      confirm_batch_threshold: 50,
      offline_privacy_lock: true,
    });
    setBanner('已填入官方 Studio 默认参数，点击「保存并立即生效」即可持久化覆盖。');
  };

  const handleAddCustomPreset = () => {
    const cleanName = newPresetName.trim();
    const cleanTpl = newPresetTemplate.trim();
    if (!cleanName || !cleanTpl) return;
    const entry = { id: `custom_${Date.now()}`, name: cleanName, template: cleanTpl };
    setDraft({
      ...draft,
      custom_rename_presets: [...(draft.custom_rename_presets || []), entry],
    });
    setNewPresetName('');
  };

  const handlePickTargetRoot = async () => {
    if (window.organizerBridge?.pickTargetRoot) {
      const picked = await window.organizerBridge.pickTargetRoot();
      if (picked) {
        setDraft({ ...draft, default_target_root: picked });
      }
    }
  };

  const activePreset = useMemo(
    () => vlmPresets.find((p) => p.id === vlmCfg?.preset_id) ?? null,
    [vlmPresets, vlmCfg?.preset_id],
  );

  return (
    <div className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Stitch Settings Top Header */}
      <div
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-xl)',
          padding: '18px 22px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: 'var(--text-primary)' }}>
                系统设置中心（DIY 个性化工坊）
              </h2>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '2px 9px',
                  borderRadius: 999,
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                  border: '1px solid var(--accent-border)',
                  fontFamily: "'JetBrains Mono', monospace",
                }}
              >
                v{appVersion} · Studio
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
              自由定制外观配色、视图密度、AI 视觉大模型与提示词、默认整理与自定义命名规则、时空聚类算法参数及隐私安全策略
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="btn" onClick={handleResetDefaults}>
              <RotateCcw size={14} />
              重置为默认配置
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void handleSaveAll()}
            >
              <Save size={14} />
              {saving ? '保存中...' : '保存并立即生效'}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
            <Search
              size={14}
              style={{
                position: 'absolute',
                left: 11,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
              }}
            />
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="快速定位设置项：强调色、密度、AI 模型、命名规则、时空聚类、去重、更新..."
              style={{
                width: '100%',
                height: 34,
                borderRadius: 9,
                border: '1px solid var(--border-strong)',
                padding: '0 12px 0 32px',
                fontSize: 12.5,
                background: 'var(--bg-canvas)',
              }}
            />
          </div>

          <div className="date-segmented-bar" style={{ flexWrap: 'wrap' }}>
            {(
              [
                ['all', '全部配置'],
                ['appearance', '外观与密度'],
                ['ai', 'AI 大模型'],
                ['organize', '整理与命名'],
                ['clustering', '时空聚类'],
                ['dedup', '去重策略'],
                ['privacy', '锁定与更新'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`date-seg-btn ${section === k ? 'active' : ''}`}
                onClick={() => setSection(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {banner && (
          <div className="scan-banner" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>
            {banner}
          </div>
        )}
      </div>

      {/* Dual-Column Stitch DIY Cards */}
      <div className="settings-grid">
        {showSection('appearance', '界面外观 强调色 主题 密度 网格尺寸 打赏 角标') && (
          <section className="settings-card">
            <div className="settings-card-head">
              <div className="settings-card-title">
                <span className="settings-icon-box" style={{ background: '#eef4ff', color: '#0066ff' }}>
                  <Palette size={17} />
                </span>
                <div>
                  <strong>界面外观与排版密度 DIY</strong>
                  <div className="settings-card-sub">自定义品牌强调色、网格密度与图卡显示元素</div>
                </div>
              </div>
              <span className="pill-count">UI / Layout</span>
            </div>

            <div className="settings-group">
              <label className="settings-label">系统主题强调色（保存即全局联动）</label>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                {ACCENT_PRESETS.map((ac) => {
                  const active = draft.accent_color.toLowerCase() === ac.color.toLowerCase();
                  return (
                    <button
                      key={ac.color}
                      type="button"
                      onClick={() => setDraft({ ...draft, accent_color: ac.color })}
                      title={ac.label}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 7,
                        padding: '5px 11px',
                        borderRadius: 999,
                        border: active ? `2px solid ${ac.color}` : '1px solid var(--border-subtle)',
                        background: active ? 'var(--accent-soft)' : '#fff',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <span
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: '50%',
                          background: ac.color,
                          display: 'inline-block',
                        }}
                      />
                      <span>{ac.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="settings-group">
              <label className="settings-label">工作台排版密度</label>
              <div className="date-segmented-bar" style={{ width: 'fit-content' }}>
                {(
                  [
                    ['compact', '紧凑高信息量'],
                    ['standard', '舒适标准（推荐）'],
                    ['relaxed', '宽松大图展示'],
                  ] as const
                ).map(([dVal, dLbl]) => (
                  <button
                    key={dVal}
                    type="button"
                    className={`date-seg-btn ${draft.density === dVal ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, density: dVal })}
                  >
                    {dLbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span className="settings-label" style={{ marginBottom: 0 }}>
                  默认相册卡片宽度
                </span>
                <strong style={{ color: 'var(--accent)', fontFamily: "'JetBrains Mono', monospace" }}>
                  {draft.grid_thumb_size} px
                </strong>
              </div>
              <input
                type="range"
                min={120}
                max={240}
                step={4}
                value={draft.grid_thumb_size}
                onChange={(e) => setDraft({ ...draft, grid_thumb_size: Number(e.target.value) })}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label className="settings-switch-row">
                <span>在缩略图角标展示锁定状态与媒体提示</span>
                <input
                  type="checkbox"
                  checked={draft.show_card_badges}
                  onChange={(e) => setDraft({ ...draft, show_card_badges: e.target.checked })}
                />
              </label>
              <label className="settings-switch-row">
                <span>在侧边栏底部展示作者交流与自愿支持卡片</span>
                <input
                  type="checkbox"
                  checked={draft.show_donate_card}
                  onChange={(e) => setDraft({ ...draft, show_donate_card: e.target.checked })}
                />
              </label>
            </div>
          </section>
        )}

        {showSection('ai', 'AI 大模型 视觉模型 Prompt API Key 通义 豆包 MiniMax Ollama') && (
          <section className="settings-card">
            <div className="settings-card-head">
              <div className="settings-card-title">
                <span className="settings-icon-box" style={{ background: '#ecfeff', color: '#0e7490' }}>
                  <Cpu size={17} />
                </span>
                <div>
                  <strong>AI 视觉大模型与分类 Prompt DIY</strong>
                  <div className="settings-card-sub">接入通义、豆包、智谱、MiniMax、OpenAI 或本地 Ollama</div>
                </div>
              </div>
              <span className="pill-count" style={{ background: vlmCfg?.enabled ? '#ecfdf5' : undefined, color: vlmCfg?.enabled ? '#047857' : undefined }}>
                {vlmCfg?.enabled ? '已启用增强' : '仅本地引擎'}
              </span>
            </div>

            {vlmCfg && (
              <>
                <label className="settings-switch-row">
                  <span>启用外部 / 本地大模型视觉推理与动态扩展脑图</span>
                  <input
                    type="checkbox"
                    checked={vlmCfg.enabled}
                    onChange={(e) => setVlmCfg({ ...vlmCfg, enabled: e.target.checked })}
                  />
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <div>
                    <label className="settings-label">选择模型平台预设</label>
                    <select
                      className="settings-input"
                      value={vlmCfg.preset_id || ''}
                      onChange={(e) => {
                        const preset = vlmPresets.find((p) => p.id === e.target.value);
                        if (preset) {
                          setVlmCfg({
                            ...vlmCfg,
                            preset_id: preset.id,
                            provider: preset.protocol,
                            base_url: preset.default_base_url,
                            model: preset.default_model,
                          });
                        }
                      }}
                    >
                      {vlmPresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}（{p.region}）
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="settings-label">模型名称</label>
                    <input
                      className="settings-input"
                      value={vlmCfg.model}
                      onChange={(e) => setVlmCfg({ ...vlmCfg, model: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <label className="settings-label">
                    API Key {activePreset?.needs_key === false ? '（本地无需 Key）' : ''}
                  </label>
                  <input
                    type="password"
                    className="settings-input"
                    value={vlmCfg.api_key}
                    placeholder={activePreset?.key_placeholder || '输入 API Key...'}
                    onChange={(e) => setVlmCfg({ ...vlmCfg, api_key: e.target.value })}
                  />
                </div>

                <div>
                  <label className="settings-label">自定义分类提示词（Prompt）</label>
                  <textarea
                    rows={3}
                    value={vlmCfg.custom_prompt || ''}
                    onChange={(e) => setVlmCfg({ ...vlmCfg, custom_prompt: e.target.value })}
                    placeholder="留空即使用内置高精度结构化 JSON 分类提示词；也可自行编写风格、场景提取指令..."
                    style={{
                      width: '100%',
                      borderRadius: 9,
                      border: '1px solid var(--border-strong)',
                      padding: '8px 10px',
                      fontSize: 12,
                      resize: 'vertical',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={busyAction === 'vlm-test'}
                    onClick={async () => {
                      setBusyAction('vlm-test');
                      try {
                        const res = await api.testVlmConfig(vlmCfg);
                        setVlmTest(res);
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                  >
                    <Brain size={14} />
                    {busyAction === 'vlm-test' ? '测试连通中...' : '测试连通'}
                  </button>
                  <button type="button" className="btn" onClick={onOpenVlmModal}>
                    <Sparkles size={14} />
                    打开完整模型配置向导
                  </button>
                  {vlmTest && (
                    <span
                      style={{
                        fontSize: 11.5,
                        color: vlmTest.ok ? '#047857' : '#dc2626',
                        fontWeight: 600,
                      }}
                    >
                      {vlmTest.ok ? `✓ ${vlmTest.message} (${vlmTest.latency_ms}ms)` : `✗ ${vlmTest.message}`}
                    </span>
                  )}
                </div>
              </>
            )}
          </section>
        )}

        {showSection('organize', '默认整理 复制 移动 命名规则 自定义模板 输出目录 杂图策略') && (
          <section className="settings-card">
            <div className="settings-card-head">
              <div className="settings-card-title">
                <span className="settings-icon-box" style={{ background: '#f5f3ff', color: '#6d28d9' }}>
                  <Wand2 size={17} />
                </span>
                <div>
                  <strong>整理策略与自定义命名模板 DIY</strong>
                  <div className="settings-card-sub">默认落盘模式、输出目录及专属高频命名模板收藏</div>
                </div>
              </div>
              <span className="pill-count">Rule Engine</span>
            </div>

            <div>
              <label className="settings-label">可选外置输出目录（留空或使用就地模式时无需填写）</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="settings-input"
                  value={draft.default_target_root}
                  placeholder="留空即直接整理原图所在目录；如需另存可填 D:\已整理照片"
                  onChange={(e) => setDraft({ ...draft, default_target_root: e.target.value })}
                />
                {window.organizerBridge?.pickTargetRoot && (
                  <button type="button" className="btn" onClick={() => void handlePickTargetRoot()}>
                    <FolderOpen size={14} />
                    选择
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label className="settings-label">默认落盘模式</label>
                <select
                  className="settings-input"
                  value={draft.default_organize_mode}
                  onChange={(e) =>
                    setDraft({ ...draft, default_organize_mode: e.target.value as 'copy' | 'move' })
                  }
                >
                  <option value="copy">安全复制（保留原始文件）</option>
                  <option value="move">直接移动（节省双倍空间）</option>
                </select>
              </div>
              <div>
                <label className="settings-label">杂图分流策略</label>
                <select
                  className="settings-input"
                  value={draft.default_junk_strategy}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      default_junk_strategy: e.target.value as 'quarantine' | 'receipts',
                    })
                  }
                >
                  <option value="quarantine">集中至 _待清理杂图 隔离目录</option>
                  <option value="receipts">并入 工作与文档 / 截图与票据</option>
                </select>
              </div>
            </div>

            <div>
              <label className="settings-label">默认批量命名规则模板</label>
              <input
                className="settings-input"
                value={draft.default_rename_template}
                onChange={(e) => setDraft({ ...draft, default_rename_template: e.target.value })}
              />
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 }}>
                {RENAME_TOKENS.map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    className="date-pill"
                    style={{ fontSize: 11, padding: '2px 8px' }}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        default_rename_template: draft.default_rename_template
                          ? `${draft.default_rename_template}_${tok}`
                          : tok,
                      })
                    }
                  >
                    + {tok}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="settings-label">我的 DIY 常用命名规则收藏（可在命名弹窗直接一键套用）</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="settings-input"
                  style={{ width: 130, flex: '0 0 auto' }}
                  value={newPresetName}
                  placeholder="规则名（如 宝宝成长）"
                  onChange={(e) => setNewPresetName(e.target.value)}
                />
                <input
                  className="settings-input"
                  style={{ flex: 1, minWidth: 160 }}
                  value={newPresetTemplate}
                  onChange={(e) => setNewPresetTemplate(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={!newPresetName.trim() || !newPresetTemplate.trim()}
                  onClick={handleAddCustomPreset}
                >
                  <Plus size={14} />
                  添加收藏
                </button>
              </div>
              {draft.custom_rename_presets.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                  {draft.custom_rename_presets.map((cp) => (
                    <div
                      key={cp.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        background: 'var(--bg-surface-low)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 8,
                        padding: '5px 10px',
                        fontSize: 12,
                      }}
                    >
                      <span>
                        <strong>{cp.name}</strong>：
                        <code style={{ color: 'var(--accent)' }}>{cp.template}</code>
                      </span>
                      <button
                        type="button"
                        className="source-icon-btn"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            custom_rename_presets: draft.custom_rename_presets.filter(
                              (x) => x.id !== cp.id,
                            ),
                          })
                        }
                        title="删除收藏规则"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {showSection('clustering', '时空聚类 事件相册 时间间隔 距离阈值 最少照片数') && (
          <section className="settings-card">
            <div className="settings-card-head">
              <div className="settings-card-title">
                <span className="settings-icon-box" style={{ background: '#ecfdf5', color: '#059669' }}>
                  <SlidersHorizontal size={17} />
                </span>
                <div>
                  <strong>时空聚类算法参数 DIY</strong>
                  <div className="settings-card-sub">精细控制事件图集切分灵敏度，避免生成上百个碎相册</div>
                </div>
              </div>
              <span className="pill-count">Clustering</span>
            </div>

            <label className="settings-switch-row">
              <span>启用自定义时空聚类参数（关闭则随图库总量智能自适应调节）</span>
              <input
                type="checkbox"
                checked={draft.cluster_custom_enabled}
                onChange={(e) => setDraft({ ...draft, cluster_custom_enabled: e.target.checked })}
              />
            </label>

            <div className="settings-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span className="settings-label" style={{ marginBottom: 0 }}>
                  同一事件最大时间跨度
                </span>
                <strong style={{ color: 'var(--accent)' }}>{draft.cluster_max_gap_hours} 小时</strong>
              </div>
              <input
                type="range"
                min={2}
                max={96}
                step={2}
                value={draft.cluster_max_gap_hours}
                onChange={(e) =>
                  setDraft({ ...draft, cluster_max_gap_hours: Number(e.target.value) })
                }
              />
            </div>

            <div className="settings-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span className="settings-label" style={{ marginBottom: 0 }}>
                  同一地点地理空间归并半径
                </span>
                <strong style={{ color: 'var(--accent)' }}>{draft.cluster_max_distance_km} 公里</strong>
              </div>
              <input
                type="range"
                min={5}
                max={200}
                step={5}
                value={draft.cluster_max_distance_km}
                onChange={(e) =>
                  setDraft({ ...draft, cluster_max_distance_km: Number(e.target.value) })
                }
              />
            </div>

            <div className="settings-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span className="settings-label" style={{ marginBottom: 0 }}>
                  自动成集最少照片数阈值
                </span>
                <strong style={{ color: 'var(--accent)' }}>{draft.cluster_min_assets} 张</strong>
              </div>
              <input
                type="range"
                min={2}
                max={25}
                step={1}
                value={draft.cluster_min_assets}
                onChange={(e) => setDraft({ ...draft, cluster_min_assets: Number(e.target.value) })}
              />
            </div>

            <div>
              <button
                type="button"
                className="btn"
                disabled={busyAction === 'recluster'}
                onClick={async () => {
                  setBusyAction('recluster');
                  try {
                    const updatedPrefs = { ...draft, cluster_custom_enabled: true };
                    setDraft(updatedPrefs);
                    await onSavePreferences(updatedPrefs);
                    const res = await api.reclusterAlbums();
                    setBanner(
                      `已按自定义时空参数（${updatedPrefs.cluster_max_gap_hours}h / ${updatedPrefs.cluster_max_distance_km}km / ≥${updatedPrefs.cluster_min_assets}张）重建事件图集：共生成 ${res.albums_created} 个图集（${res.assets_grouped} 张照片）。`,
                    );
                    await onRefreshLibrary();
                  } finally {
                    setBusyAction(null);
                  }
                }}
              >
                <RefreshCw size={14} />
                {busyAction === 'recluster' ? '正在重建图集...' : '保存参数并立即时空重聚类'}
              </button>
            </div>
          </section>
        )}

        {showSection('dedup', '去重策略 回收站 永久删除 自动清理 连拍相似') && (
          <section className="settings-card">
            <div className="settings-card-head">
              <div className="settings-card-title">
                <span className="settings-icon-box" style={{ background: '#fff7ed', color: '#ea580c' }}>
                  <Eraser size={17} />
                </span>
                <div>
                  <strong>自动去重与相似冗余清理 DIY</strong>
                  <div className="settings-card-sub">始终保留画质最佳原图，支持回收站与永久释放两种模式</div>
                </div>
              </div>
              <span className="pill-count">Dedup Guard</span>
            </div>

            <label className="settings-switch-row">
              <span>每次目录扫描完成后自动清理完全重复图片</span>
              <input
                type="checkbox"
                checked={dedupCfg.auto_dedup_after_scan}
                onChange={(e) =>
                  setDedupCfg({ ...dedupCfg, auto_dedup_after_scan: e.target.checked })
                }
              />
            </label>

            <div>
              <label className="settings-label">自动清理认定范围</label>
              <select
                className="settings-input"
                value={dedupCfg.auto_scope}
                onChange={(e) =>
                  setDedupCfg({
                    ...dedupCfg,
                    auto_scope: e.target.value as DedupSettings['auto_scope'],
                  })
                }
              >
                <option value="exact_only">仅清理完全重复原文件（SHA-256 一致，零误删）</option>
                <option value="exact_and_high_burst">完全重复 + 高度相似连拍（择优保留最清晰）</option>
              </select>
            </div>

            <div>
              <label className="settings-label">冗余副本清理去向</label>
              <select
                className="settings-input"
                value={dedupCfg.delete_mode}
                onChange={(e) =>
                  setDedupCfg({
                    ...dedupCfg,
                    delete_mode: e.target.value as DedupSettings['delete_mode'],
                  })
                }
              >
                <option value="trash">移入 Windows 系统回收站（推荐，误删可恢复）</option>
                <option value="permanent">直接永久删除副本（立即释放磁盘空间）</option>
              </select>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn" onClick={() => onJumpView('dedup')}>
                前往去重中心预览冗余照片
              </button>
              <button type="button" className="btn" onClick={() => onJumpView('tags')}>
                前往标签体系管理自定义标签
              </button>
            </div>
          </section>
        )}

        {showSection('privacy', '隐私锁定 保护 离线 更新通道 GitHub 自定义源') && (
          <section className="settings-card">
            <div className="settings-card-head">
              <div className="settings-card-title">
                <span className="settings-icon-box" style={{ background: '#f1f5f9', color: '#0f172a' }}>
                  <ShieldCheck size={17} />
                </span>
                <div>
                  <strong>锁定保护总览与更新源通道 DIY</strong>
                  <div className="settings-card-sub">100% 本地索引隐私守护 · 查看锁定资产及切换版本检查源</div>
                </div>
              </div>
              <span className="pill-count" style={{ background: '#ecfdf5', color: '#047857' }}>
                本地离线引擎
              </span>
            </div>

            <div
              style={{
                background: 'var(--bg-surface-low)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 10,
                padding: '10px 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12.5 }}>
                <div style={{ fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Lock size={14} color="#d97706" />
                  <span>当前受锁定保护资产</span>
                </div>
                <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>
                  已锁定图库源 <strong>{lockedSources}</strong> 个 · 已独立锁定照片{' '}
                  <strong>{lockedAssets}</strong> 张（全库修改会自动跳过保护）
                </div>
              </div>
              <button type="button" className="btn" onClick={() => onJumpView('library')}>
                查看全部图库
              </button>
            </div>

            {updateCfg && (
              <>
                <label className="settings-switch-row">
                  <span>启动时后台检查更新提示（离线环境下自动静默跳过）</span>
                  <input
                    type="checkbox"
                    checked={updateCfg.auto_check}
                    onChange={(e) => setUpdateCfg({ ...updateCfg, auto_check: e.target.checked })}
                  />
                </label>
                <div>
                  <label className="settings-label">自定义局域网 / 私有更新清单 URL</label>
                  <input
                    className="settings-input"
                    value={updateCfg.custom_url || ''}
                    placeholder="https://example.com/version.json（选填）"
                    onChange={(e) => setUpdateCfg({ ...updateCfg, custom_url: e.target.value })}
                  />
                </div>
              </>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <CheckCircle2 size={13} color="#059669" />
                {updateResult?.message || `当前软件版本 v${appVersion}`}
              </span>
              <button type="button" className="btn" onClick={onOpenUpdateModal}>
                打开版本检测与升级中心
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
