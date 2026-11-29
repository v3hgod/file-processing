import { Calendar } from 'lucide-react';
import { PhotoCard } from '../components/PhotoCard';
import type { AssetItem, TimelineGroup } from '../types/api';

interface TimelineViewProps {
  groups: TimelineGroup[];
  onOpenAsset: (asset: AssetItem) => void;
}

export function TimelineView({ groups, onOpenAsset }: TimelineViewProps) {
  if (groups.length === 0) {
    return (
      <div className="empty-state">
        <Calendar size={36} color="#94a3b8" />
        <div style={{ fontWeight: 600 }}>时间线暂无照片</div>
        <div style={{ fontSize: 13 }}>添加本地照片文件夹并点击「立即扫描」，将按拍摄日期自动排列。</div>
      </div>
    );
  }

  return (
    <div className="scroll-view">
      {groups.map((group) => (
        <section key={group.year_month} className="timeline-group">
          <h3 className="timeline-group-title">
            <span>{group.label}</span>
            <span className="pill-count">{group.count} 张</span>
          </h3>
          <div className="photo-grid">
            {group.items.map((item) => (
              <PhotoCard key={item.id} asset={item} onSelect={onOpenAsset} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
