import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  RotateCcw,
  Sparkles,
  Wand2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import type { AiProviderPreset, VlmConfig, VlmTestResult } from '../types/api';

interface AiConfigModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (cfg: VlmConfig) => void;
}

const PROMPT_TEMPLATES: Array<{ id: string; label: string; desc: string; build: (base: string) => string }> = [
  {
    id: 'balanced',
    label: '均衡归档（推荐）',
    desc: '准确区分人像/地点/风景/生活，并在出现全新高频元素时自动扩展子类',
    build: (base) => base,
  },
  {
    id: 'fine_scene',
    label: '精细场景 + 命名增强',
    desc: '重点提炼 2~4 字场景标签与具体子类，直接服务规则批量重命名与动态脑图',
    build: () =>
      '你是极致精细的相册场景分析师。请严格返回单个合法 JSON（不要 Markdown 代码块）：\n' +
      '{\n' +
      '  "category": "人像 / 地点 / 风景 / 生活 之一",\n' +
      '  "subcategory": "具体精准的2到6字中文子类（如 亲子出游/日落晚霞/猫狗萌宠/咖啡探店/毕业典礼/雪景/车展 等，不要笼统写 日常随拍）",\n' +
      '  "scene_tag": "2到4字核心命名词（用于重命名文件名，如 西湖夜景/生日蛋糕/猫咪特写）",\n' +
      '  "tags": ["3到4个精确画面元素标签"],\n' +
      '  "is_junk": false,\n' +
      '  "reason": "简短说明画面核心元素"\n' +
      '}\n参考分类：{candidates}。',
  },
  {
    id: 'strict_junk',
    label: '严格去杂图模式',
    desc: '强化识别聊天截图、网页截屏、快递码、账单票据和模糊废片并标记清理',
    build: () =>
      '你是严苛的个人数字资产清理助手。请严格返回单个合法 JSON（不要 Markdown 代码块）：\n' +
      '{\n' +
      '  "category": "人像 / 地点 / 风景 / 生活 之一",\n' +
      '  "subcategory": "对应子类（截屏/二维码/账单/通知单等统一归入 截图与票据）",\n' +
      '  "scene_tag": "2到4字核心词",\n' +
      '  "tags": ["核心标签"],\n' +
      '  "is_junk": true,\n' +
      '  "reason": "若为聊天记录、账单、付款码、模糊晃动或误拍废片请将 is_junk 设为 true 并写明原因，正常照片设为 false"\n' +
      '}\n参考分类：{candidates}。',
  },
];

export function AiConfigModal({ open, onClose, onSaved }: AiConfigModalProps) {
  const [presets, setPresets] = useState<AiProviderPreset[]>([]);
  const [defaultPrompt, setDefaultPrompt] = useState('');
  const [cfg, setCfg] = useState<VlmConfig>({
    enabled: false,
    allow_cloud: false,
    analysis_mode: 'low_confidence',
    preset_id: 'qwen',
    provider: 'openai_compat',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-plus-latest',
    api_key: '',
    custom_prompt: '',
  });
  const [showKey, setShowKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<VlmTestResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setTestResult(null);
    void Promise.all([api.getVlmPresets(), api.getVlmConfig()]).then(([pRes, cRes]) => {
      setPresets(pRes.presets);
      setDefaultPrompt(pRes.default_prompt);
      setCfg({
        enabled: cRes.enabled,
        allow_cloud: cRes.allow_cloud ?? false,
        analysis_mode: cRes.analysis_mode ?? 'low_confidence',
        preset_id: cRes.preset_id || (cRes.provider === 'ollama' ? 'ollama' : 'qwen'),
        provider: cRes.provider,
        base_url: cRes.base_url,
        model: cRes.model,
        api_key: cRes.api_key || '',
        has_api_key: cRes.has_api_key,
        custom_prompt: cRes.custom_prompt || '',
      });
    });
  }, [open]);

  if (!open) return null;

  const activePreset = presets.find((p) => p.id === cfg.preset_id) || presets[0];

  const handleSelectPreset = (preset: AiProviderPreset) => {
    setTestResult(null);
    setCfg((prev) => ({
      ...prev,
      enabled: true,
      preset_id: preset.id,
      provider: preset.protocol,
      base_url: preset.default_base_url,
      allow_cloud: prev.base_url === preset.default_base_url ? prev.allow_cloud : false,
      model: preset.default_model,
      api_key: prev.preset_id === preset.id ? prev.api_key : '',
    }));
  };

  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(cfg.base_url.trim());
  const mayEnable = isLocal || cfg.allow_cloud === true;

  const handleOneClickSetupAndTest = async () => {
    if (!mayEnable) {
      setTestResult({ ok: false, latency_ms: 0, message: '请先确认是否允许把照片发送到此端点。' });
      return;
    }
    const nextCfg: VlmConfig = { ...cfg, enabled: true };
    if (activePreset?.needs_key && !nextCfg.api_key.trim()) {
      setTestResult({
        ok: false,
        latency_ms: 0,
        message: `请先粘贴「${activePreset.name}」的 API Key 再一键配置测试。`,
      });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testVlmConfig(nextCfg);
      setTestResult(res);
      if (res.ok) {
        await api.updateVlmConfig(nextCfg);
        setCfg(nextCfg);
        onSaved?.(nextCfg);
      }
    } catch (err) {
      setTestResult({ ok: false, latency_ms: 0, message: String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveOnly = async (enabledState: boolean) => {
    if (enabledState && !mayEnable) return;
    setSaving(true);
    try {
      const nextCfg = { ...cfg, enabled: enabledState };
      await api.updateVlmConfig(nextCfg);
      onSaved?.(nextCfg);
      onClose();
    } catch (err) {
      setTestResult({ ok: false, latency_ms: 0, message: String(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(740px, 95vw)',
          maxHeight: '90vh',
          overflowY: 'auto',
          gap: 16,
        }}
      >
        {/* 头部标题 */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Cpu size={20} color="#2563eb" />
              <strong style={{ fontSize: 17, color: '#0f172a' }}>一键配置主流 AI 视觉大模型</strong>
              <span
                style={{
                  fontSize: 11,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: cfg.enabled ? '#ecfdf5' : '#f1f5f9',
                  color: cfg.enabled ? '#047857' : '#64748b',
                  fontWeight: 700,
                }}
              >
                {cfg.enabled && mayEnable ? 'AI 增强已开启' : '当前仅用本地内置识别'}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
              选择下方任意主流平台，输入 API Key 后点击「一键配置并测试连通」即可自动启用，并智能点亮脑图中的新场景元素。
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}
          >
            <X size={18} />
          </button>
        </div>

        {/* 第 1 步：主流模型供应商快捷卡片 */}
        <div>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: '#334155', marginBottom: 8 }}>
            1. 选择 AI 模型平台（自动匹配接口协议与推荐视觉模型）
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(156px, 1fr))',
              gap: 8,
            }}
          >
            {presets.map((preset) => {
              const selected = cfg.preset_id === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  style={{
                    textAlign: 'left',
                    padding: '9px 11px',
                    borderRadius: 11,
                    border: selected ? '2px solid #2563eb' : '1px solid #e2e8f0',
                    background: selected ? '#eff6ff' : '#f8fafc',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    transition: 'all 0.14s ease',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                    <strong style={{ fontSize: 12.5, color: selected ? '#1e40af' : '#0f172a' }}>
                      {preset.name}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#64748b' }}>{preset.vendor}</span>
                    <span
                      style={{
                        fontSize: 10,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background:
                          preset.region === '无需 Key'
                            ? '#dcfce7'
                            : preset.region === '国内高速'
                              ? '#dbeafe'
                              : '#f1f5f9',
                        color:
                          preset.region === '无需 Key'
                            ? '#15803d'
                            : preset.region === '国内高速'
                              ? '#1d4ed8'
                              : '#475569',
                        fontWeight: 600,
                      }}
                    >
                      {preset.region}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 第 2 步：输入 API Key 一键配置区 */}
        <div
          style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: 13,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a' }}>
              2. 输入 API Key（{activePreset?.name || '模型'}）即可一键配置
            </span>
            {activePreset && activePreset.models.length > 0 && (
              <select
                value={cfg.model}
                onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
                style={{
                  height: 30,
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  padding: '0 8px',
                  fontSize: 12,
                  background: '#fff',
                }}
              >
                {activePreset.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                {!activePreset.models.some((m) => m.id === cfg.model) && (
                  <option value={cfg.model}>{cfg.model}</option>
                )}
              </select>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ position: 'relative', flex: 1 }}>
              <KeyRound
                size={15}
                color="#94a3b8"
                style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type={showKey ? 'text' : 'password'}
                value={cfg.api_key}
                onChange={(e) => setCfg({ ...cfg, api_key: e.target.value })}
                placeholder={activePreset?.key_placeholder || '输入 API Key...'}
                style={{
                  width: '100%',
                  height: 40,
                  borderRadius: 10,
                  border: '1.5px solid #cbd5e1',
                  padding: '0 36px 0 34px',
                  fontSize: 13,
                  background: '#fff',
                }}
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: '#64748b',
                }}
                title={showKey ? '隐藏密钥' : '显示密钥'}
              >
                {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              style={{ height: 40, padding: '0 16px', fontSize: 13 }}
              disabled={testing}
              onClick={() => void handleOneClickSetupAndTest()}
            >
              <Zap size={15} />
              {testing ? '正在校验连通...' : '一键配置并测试'}
            </button>
          </div>

          <div style={{ fontSize: 11.5, color: '#64748b' }}>
            {activePreset?.key_hint}
          </div>

          {testResult && (
            <div
              style={{
                borderRadius: 10,
                padding: '9px 12px',
                background: testResult.ok ? '#ecfdf5' : '#fef2f2',
                border: `1px solid ${testResult.ok ? '#a7f3d0' : '#fecaca'}`,
                color: testResult.ok ? '#065f46' : '#991b1b',
                fontSize: 12.5,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              {testResult.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
              <span>{testResult.message}</span>
            </div>
          )}
        </div>

        {/* 第 3 步：优化提示词 & 高级配置折叠 */}
        <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, overflow: 'hidden' }}>
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            style={{
              width: '100%',
              padding: '10px 14px',
              background: '#f8fafc',
              border: 'none',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 12.5,
              fontWeight: 700,
              color: '#334155',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Wand2 size={14} color="#2563eb" />
              识别提示词优化与高级接口参数（可一键套用场景策略）
            </span>
            {showAdvanced ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>

          <div className="vlm-authorization">
          {!isLocal && <label>
            <input type="checkbox" checked={Boolean(cfg.allow_cloud)}
              onChange={(event) => setCfg({ ...cfg, allow_cloud: event.target.checked })} />
            允许识别时将照片发送到当前端点
          </label>}
          <label>
            VLM 分析范围
            <select value={cfg.analysis_mode ?? 'low_confidence'}
              onChange={(event) => setCfg({ ...cfg, analysis_mode: event.target.value === 'all' ? 'all' : 'low_confidence' })}>
              <option value="low_confidence">低置信度照片</option>
              <option value="all">当前识别范围内的所有照片</option>
            </select>
          </label>
        </div>
        {showAdvanced && (
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, borderTop: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: '#475569', fontWeight: 600 }}>快捷提示词策略：</span>
                {PROMPT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="btn"
                    style={{ height: 29, fontSize: 12 }}
                    title={tpl.desc}
                    onClick={() =>
                      setCfg((prev) => ({
                        ...prev,
                        custom_prompt: tpl.id === 'balanced' ? '' : tpl.build(defaultPrompt),
                      }))
                    }
                  >
                    <Sparkles size={12} color="#2563eb" />
                    {tpl.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn"
                  style={{ height: 29, fontSize: 12 }}
                  onClick={() => setCfg((prev) => ({ ...prev, custom_prompt: '' }))}
                >
                  <RotateCcw size={12} />
                  恢复默认提示词
                </button>
              </div>

              <textarea
                rows={6}
                value={cfg.custom_prompt || defaultPrompt}
                onChange={(e) => setCfg({ ...cfg, custom_prompt: e.target.value })}
                style={{
                  width: '100%',
                  borderRadius: 9,
                  border: '1px solid #cbd5e1',
                  padding: 10,
                  fontSize: 12,
                  lineHeight: 1.55,
                  fontFamily: 'inherit',
                  resize: 'vertical',
                }}
              />

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: '#475569' }}>
                  <span>接口地址（Base URL）</span>
                  <input
                    value={cfg.base_url}
                    onChange={(e) => setCfg({ ...cfg, base_url: e.target.value, allow_cloud: false })}
                    style={{ height: 34, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 12 }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: '#475569' }}>
                  <span>自定义模型 ID</span>
                  <input
                    value={cfg.model}
                    onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
                    style={{ height: 34, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 12 }}
                  />
                </label>
              </div>
            </div>
          )}
        </div>

        {/* 底部保存栏 */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => void handleSaveOnly(false)}
          >
            暂不启用云端（仅用本地离线引擎）
          </button>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void handleSaveOnly(true)}
              aria-disabled={!mayEnable}
            >
              {saving ? '保存中...' : '保存配置并启用'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
