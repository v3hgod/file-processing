import type { LibraryScale } from '../types/api';
import { useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  Image as ImageIcon,
  Maximize,
  RotateCcw,
  Scissors,
  Smile,
  Sparkles,
  User,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { buildFaceThumbUrl } from '../api/client';
import type { GalleryFacets, GalleryFilterState } from '../types/api';

interface GalleryFilterBarProps {
  facets: GalleryFacets | null;
  filter: GalleryFilterState;
  onChangeFilter: (next: GalleryFilterState) => void;
  thumbSize: number;
  originalRatio?: boolean;
  onOriginalRatioChange?: (enabled: boolean) => void;
  onThumbSizeChange: (size: number) => void;
  granularity?: LibraryScale;
  onGranularityChange?: (g: LibraryScale) => void;
}

export const EMPTY_GALLERY_FILTER: GalleryFilterState = {
  device: '',
  sourceId: '',
  mediaKind: 'all',
  personIds: [],
  cities: [],
  themes: [],
  tags: [],
  year: 'all',
  yearMonth: 'all',
  day: 'all',
};

const MEDIA_ICONS: Record<string, typeof ImageIcon> = {
  all: ImageIcon,
  photo: Camera,
  portrait: User,
  selfie: Smile,
  screenshot: Scissors,
  long: Maximize,
  animated: Film,
};

export function GalleryFilterBar({
  facets,
  filter,
  onChangeFilter,
  thumbSize,
  originalRatio,
  onOriginalRatioChange,
  onThumbSizeChange,
  granularity,
  onGranularityChange,
}: GalleryFilterBarProps) {
  const [mediaMenuOpen, setMediaMenuOpen] = useState(false);
  const [smartMenuOpen, setSmartMenuOpen] = useState(false);
  const [draftMediaKind, setDraftMediaKind] = useState(filter.mediaKind);

  const [draftPeople, setDraftPeople] = useState<string[]>(filter.personIds);
  const [draftCities, setDraftCities] = useState<string[]>(filter.cities);
  const [draftThemes, setDraftThemes] = useState<string[]>(filter.themes);
  const [expandPlaces, setExpandPlaces] = useState(false);
  const [expandThemes, setExpandThemes] = useState(false);

  const hasActiveFilter =
    Boolean(filter.device) ||
    Boolean(filter.sourceId) ||
    filter.mediaKind !== 'all' ||
    filter.personIds.length > 0 ||
    filter.cities.length > 0 ||
    filter.themes.length > 0 ||
    (filter.tags?.length ?? 0) > 0 ||
    filter.year !== 'all' ||
    (Boolean(filter.yearMonth) && filter.yearMonth !== 'all');

  const smartSelectedCount =
    filter.personIds.length + filter.cities.length + filter.themes.length;

  const activeMediaLabel =
    facets?.media_types.find((m) => m.id === filter.mediaKind)?.label || '媒体类型';

  const openMediaPopover = () => {
    setDraftMediaKind(filter.mediaKind);
    setSmartMenuOpen(false);
    setMediaMenuOpen((v) => !v);
  };

  const openSmartPopover = () => {
    setDraftPeople(filter.personIds);
    setDraftCities(filter.cities);
    setDraftThemes(filter.themes);
    setMediaMenuOpen(false);
    setSmartMenuOpen((v) => !v);
  };

  const toggleArr = (list: string[], val: string) =>
    list.includes(val) ? list.filter((x) => x !== val) : [...list, val];

  const peopleList = facets?.people ?? [];
  const placesList = facets?.places ?? [];
  const themesList = facets?.themes ?? [];

  const shownPlaces = expandPlaces ? placesList : placesList.slice(0, 8);
  const shownThemes = expandThemes ? themesList : themesList.slice(0, 10);

  return (
    <div className="gf-wrap">
      <div className="gf-bar">
        <div className="gf-left">
          {/* 全部设备 */}
          <select
            className="gf-select"
            value={filter.device}
            onChange={(e) => onChangeFilter({ ...filter, device: e.target.value })}
          >
            <option value="">全部设备</option>
            {(facets?.devices ?? []).map((d) => (
              <option key={d.value} value={d.value}>
                {d.label} ({d.count})
              </option>
            ))}
          </select>

          {/* 全部来源 */}
          <select
            className="gf-select"
            value={filter.sourceId}
            onChange={(e) => onChangeFilter({ ...filter, sourceId: e.target.value })}
          >
            <option value="">全部来源</option>
            {(facets?.sources ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({s.count})
              </option>
            ))}
          </select>

          {/* 媒体类型下拉（参考夸克网盘截图2） */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className={`gf-trigger ${filter.mediaKind !== 'all' ? 'active' : ''}`}
              onClick={openMediaPopover}
            >
              <span>{filter.mediaKind === 'all' ? '媒体类型' : activeMediaLabel}</span>
              <ChevronDown size={14} />
            </button>

            {mediaMenuOpen && (
              <div className="gf-popover" style={{ width: 250 }}>
                <div className="gf-popover-title">选择媒体类型</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {(facets?.media_types ?? []).map((mt) => {
                    const Icon = MEDIA_ICONS[mt.id] || ImageIcon;
                    const checked = draftMediaKind === mt.id;
                    return (
                      <button
                        key={mt.id}
                        type="button"
                        className={`gf-list-item ${checked ? 'selected' : ''}`}
                        onClick={() => setDraftMediaKind(mt.id)}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Icon size={15} color={checked ? '#2563eb' : '#64748b'} />
                          <span>{mt.label}</span>
                          {mt.id === 'long' || mt.id === 'selfie' ? (
                            <span style={{ fontSize: 10, color: '#2563eb', fontWeight: 700 }}>智能</span>
                          ) : null}
                        </span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#64748b' }}>
                          {mt.count}
                          {checked && <Check size={14} color="#2563eb" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="gf-popover-footer">
                  <button type="button" className="btn" style={{ height: 30 }} onClick={() => setMediaMenuOpen(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ height: 30 }}
                    onClick={() => {
                      onChangeFilter({ ...filter, mediaKind: draftMediaKind });
                      setMediaMenuOpen(false);
                    }}
                  >
                    确认
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 智能找图：人物 / 地点 / 事物（参考夸克网盘截图3 & 4） */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className={`gf-trigger ${smartSelectedCount > 0 ? 'active' : ''}`}
              onClick={openSmartPopover}
            >
              <Sparkles size={14} color={smartSelectedCount > 0 ? '#2563eb' : '#64748b'} />
              <span>
                智能找图：人物 / 地点 / 事物
                {smartSelectedCount > 0 ? ` (${smartSelectedCount})` : ''}
              </span>
              {peopleList.length > 0 && (
                <span className="gf-avatar-stack">
                  {peopleList.slice(0, 3).map((p) =>
                    p.cover_face_id ? (
                      <img key={p.id} src={buildFaceThumbUrl(p.cover_face_id)} alt={p.label} />
                    ) : null,
                  )}
                </span>
              )}
              <ChevronDown size={14} />
            </button>

            {smartMenuOpen && (
              <div className="gf-popover" style={{ width: 470, maxWidth: '90vw' }}>
                {/* 人物头像墙 */}
                <div>
                  <div className="gf-section-head">
                    <span>人物</span>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>点击头像可多选</span>
                  </div>
                  {peopleList.length === 0 ? (
                    <div style={{ fontSize: 12, color: '#94a3b8', padding: '6px 0' }}>
                      暂无人物聚类（运行顶部「智能识别」后自动提取人脸头像）
                    </div>
                  ) : (
                    <div className="gf-people-grid">
                      {peopleList.map((p) => {
                        const checked = draftPeople.includes(p.id);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`gf-face-btn ${checked ? 'checked' : ''}`}
                            onClick={() => setDraftPeople((prev) => toggleArr(prev, p.id))}
                            title={`${p.label} (${p.asset_count} 张)`}
                          >
                            {p.cover_face_id ? (
                              <img src={buildFaceThumbUrl(p.cover_face_id)} alt={p.label} />
                            ) : (
                              <div className="gf-face-fallback">
                                <User size={18} />
                              </div>
                            )}
                            <span>{p.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 地点 */}
                <div>
                  <div className="gf-section-head">
                    <span>地点</span>
                    {placesList.length > 8 && (
                      <button
                        type="button"
                        className="gf-link-btn"
                        onClick={() => setExpandPlaces((v) => !v)}
                      >
                        {expandPlaces ? (
                          <>
                            收起 <ChevronUp size={12} />
                          </>
                        ) : (
                          <>
                            展开 <ChevronDown size={12} />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  {placesList.length === 0 ? (
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>暂无含定位信息的城市</div>
                  ) : (
                    <div className="gf-chips-wrap">
                      {shownPlaces.map((pl) => {
                        const checked = draftCities.includes(pl.city);
                        return (
                          <button
                            key={pl.city}
                            type="button"
                            className={`gf-chip ${checked ? 'checked' : ''}`}
                            onClick={() => setDraftCities((prev) => toggleArr(prev, pl.city))}
                          >
                            {pl.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 事物 / 主题 */}
                <div>
                  <div className="gf-section-head">
                    <span>事物 / 场景主题</span>
                    {themesList.length > 10 && (
                      <button
                        type="button"
                        className="gf-link-btn"
                        onClick={() => setExpandThemes((v) => !v)}
                      >
                        {expandThemes ? (
                          <>
                            收起 <ChevronUp size={12} />
                          </>
                        ) : (
                          <>
                            展开 <ChevronDown size={12} />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  {themesList.length === 0 ? (
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>
                      运行扫描或智能识别后，将在此点亮「风景、聚餐、食物、动物」等主题标签
                    </div>
                  ) : (
                    <div className="gf-chips-wrap">
                      {shownThemes.map((th) => {
                        const checked = draftThemes.includes(th.label);
                        return (
                          <button
                            key={th.label}
                            type="button"
                            className={`gf-chip ${checked ? 'checked' : ''}`}
                            onClick={() => setDraftThemes((prev) => toggleArr(prev, th.label))}
                          >
                            <span>{th.emoji}</span>
                            <span>{th.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="gf-popover-footer" style={{ justifyContent: 'space-between' }}>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 30 }}
                    onClick={() => {
                      setDraftPeople([]);
                      setDraftCities([]);
                      setDraftThemes([]);
                    }}
                  >
                    重置
                  </button>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn" style={{ height: 30 }} onClick={() => setSmartMenuOpen(false)}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ height: 30 }}
                      onClick={() => {
                        onChangeFilter({
                          ...filter,
                          personIds: draftPeople,
                          cities: draftCities,
                          themes: draftThemes,
                        });
                        setSmartMenuOpen(false);
                      }}
                    >
                      确定
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 重置按钮 */}
          {hasActiveFilter && (
            <button
              type="button"
              className="btn"
              style={{ height: 33, fontSize: 12 }}
              onClick={() => onChangeFilter(EMPTY_GALLERY_FILTER)}
            >
              <RotateCcw size={13} />
              重置
            </button>
          )}
        </div>

        {/* 右侧：缩略图密度缩放条 + 年 / 月 / 日切换（参考夸克网盘截图1） */}
        <div className="gf-right">
          <div className="gf-zoom-box" title="调节照片墙网格缩放大小">
            <ZoomOut size={13} color="#64748b" />
            <input
              type="range"
              min={96}
              max={220}
              step={8}
              value={thumbSize}
              onChange={(e) => onThumbSizeChange(Number(e.target.value))}
            />
            <ZoomIn size={13} color="#64748b" />
          </div>

          {onOriginalRatioChange && (
            <button type="button" className="btn" aria-pressed={originalRatio}
              onClick={() => onOriginalRatioChange(!originalRatio)}>
              {originalRatio ? '原始比例' : '正方形'}
            </button>
          )}
          {granularity && onGranularityChange && (
            <div className="date-segmented-bar" title="切换按年 / 按月 / 按日的时间分组视图">
              {(
                [
                  ['year', '年'],
                  ['month', '月'],
                  ['day', '日'],
                  ['all', '全部'],
                ] as const
              ).map(([gVal, gLabel]) => (
                <button
                  key={gVal}
                  type="button"
                  className={`date-seg-btn ${granularity === gVal ? 'active' : ''}`}
                  onClick={() => onGranularityChange(gVal)}
                >
                  {gLabel}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 精致年 / 月快捷日期胶囊条 */}
      {(facets?.years?.length ?? 0) > 0 && (
        <div className="date-ribbon">
          <span className="date-ribbon-label">年份</span>
          <button
            type="button"
            className={`date-pill ${filter.year === 'all' ? 'active' : ''}`}
            onClick={() => onChangeFilter({ ...filter, year: 'all', yearMonth: 'all' })}
          >
            全部
          </button>
          {(facets?.years ?? []).map((y) => (
            <button
              key={y}
              type="button"
              className={`date-pill ${filter.year === y ? 'active' : ''}`}
              onClick={() =>
                onChangeFilter({
                  ...filter,
                  year: filter.year === y ? 'all' : y,
                  yearMonth: 'all',
                })
              }
            >
              {y} 年
            </button>
          ))}

          {filter.year !== 'all' && (facets?.months ?? []).filter((m) => m.startsWith(filter.year)).length > 0 && (
            <>
              <span className="date-ribbon-divider" />
              <span className="date-ribbon-label">月份</span>
              <button
                type="button"
                className={`date-pill ${!filter.yearMonth || filter.yearMonth === 'all' ? 'active' : ''}`}
                onClick={() => onChangeFilter({ ...filter, yearMonth: 'all' })}
              >
                全年
              </button>
              {(facets?.months ?? [])
                .filter((m) => m.startsWith(filter.year))
                .slice()
                .reverse()
                .map((ym) => (
                  <button
                    key={ym}
                    type="button"
                    className={`date-pill ${filter.yearMonth === ym ? 'active' : ''}`}
                    onClick={() =>
                      onChangeFilter({
                        ...filter,
                        yearMonth: filter.yearMonth === ym ? 'all' : ym,
                      })
                    }
                  >
                    {Number(ym.slice(5, 7))} 月
                  </button>
                ))}
            </>
          )}
        </div>
      )}

      {/* 已选过滤条件标签汇总 */}
      {hasActiveFilter && (
        <div className="gf-active-tags">
          {filter.year !== 'all' && (
            <span className="gf-active-tag" onClick={() => onChangeFilter({ ...filter, year: 'all', yearMonth: 'all' })}>
              年份：{filter.year}年 ×
            </span>
          )}
          {filter.yearMonth && filter.yearMonth !== 'all' && (
            <span className="gf-active-tag" onClick={() => onChangeFilter({ ...filter, yearMonth: 'all' })}>
              月份：{filter.yearMonth} ×
            </span>
          )}
          {(filter.tags ?? []).map((tg) => (
            <span
              key={tg}
              className="gf-active-tag"
              onClick={() =>
                onChangeFilter({ ...filter, tags: (filter.tags ?? []).filter((x) => x !== tg) })
              }
            >
              标签：{tg} ×
            </span>
          ))}
          {filter.mediaKind !== 'all' && (
            <span className="gf-active-tag" onClick={() => onChangeFilter({ ...filter, mediaKind: 'all' })}>
              类型：{activeMediaLabel} ×
            </span>
          )}
          {filter.personIds.map((pid) => {
            const name = facets?.people.find((p) => p.id === pid)?.label || '人物';
            return (
              <span
                key={pid}
                className="gf-active-tag"
                onClick={() =>
                  onChangeFilter({
                    ...filter,
                    personIds: filter.personIds.filter((x) => x !== pid),
                  })
                }
              >
                人物：{name} ×
              </span>
            );
          })}
          {filter.cities.map((c) => (
            <span
              key={c}
              className="gf-active-tag"
              onClick={() =>
                onChangeFilter({ ...filter, cities: filter.cities.filter((x) => x !== c) })
              }
            >
              地点：{c} ×
            </span>
          ))}
          {filter.themes.map((t) => (
            <span
              key={t}
              className="gf-active-tag"
              onClick={() =>
                onChangeFilter({ ...filter, themes: filter.themes.filter((x) => x !== t) })
              }
            >
              主题：{t} ×
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
