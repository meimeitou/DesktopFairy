import { useAnchoredPanel } from "../../hooks/useAnchoredPanel";
import { Button, Input } from "@cherrystudio/ui";
import { Book, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import AgentCatalogToggleList from "../settings/agent/AgentCatalogToggleList";
import { useKnowledgeBases } from "../../hooks/useKnowledgeBases";
import "./AgentKnowledgeField.css";

interface Props {
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}

export default function AgentKnowledgeField({ selectedIds, onChange, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { bases, loaded } = useKnowledgeBases();
  const panelRef = useAnchoredPanel(open, {
    align: "end", width: 310, maxHeight: 330, gap: 6,
    onDismiss() {
      setOpen(false);
      setSearch("");
    },
  });

  // Only prune removed vaults after the first successful load.
  useEffect(() => {
    const valid = new Set(bases.map((b) => b.id));
    if (loaded && selectedIds.some((id) => !valid.has(id))) {
      onChange(selectedIds.filter((id) => valid.has(id)));
    }
  }, [bases, loaded, selectedIds, onChange]);

  const enabledIds = new Set(selectedIds);
  const query = search.trim().toLowerCase();
  const addable = bases.filter((base) => !enabledIds.has(base.id) && base.name.toLowerCase().includes(query));

  const add = (id: string) => {
    onChange([...selectedIds, id]);
    setOpen(false);
    setSearch("");
  };
  const remove = (id: string) => onChange(selectedIds.filter((x) => x !== id));

  return (
    <>
      <div className="agent-kb-head">
        <p className="agent-section-summary">
          智能体可以在关联的本地知识库中搜索、读取、新建、编辑和删除笔记。
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Plus size={14} />添加知识库
        </Button>
        {open && (
          <div ref={panelRef} className="agent-kb-pop" role="group" aria-label="添加知识库">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索知识库…"
              aria-label="搜索知识库"
            />
            {addable.length === 0 ? (
              <p className="agent-catalog-empty">{query ? "未找到可添加的知识库" : "没有更多可用的知识库"}</p>
            ) : (
              addable.map((base) => (
                <button key={base.id} type="button" className="agent-kb-pop-row"
                  disabled={disabled} onClick={() => add(base.id)}>
                  <Book size={15} />
                  <span>{base.name}</span>
                  <small>{base.fileCount} 篇笔记</small>
                </button>
              ))
            )}
          </div>
        )}
      </div>
      <AgentCatalogToggleList
        layout="card"
        icon={Book}
        items={bases.map(({ id, name, fileCount }) => ({ id, name, description: fileCount + " 篇笔记" }))}
        enabledIds={enabledIds}
        onToggle={(id, enabled) => enabled ? add(id) : remove(id)}
        disabled={disabled}
        emptyLabel={loaded ? "请先在「设置 → 知识库」中添加笔记目录。" : "正在加载知识库…"}
      />
    </>
  );
}
