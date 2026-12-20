"use client";

import { useState } from "react";
import {
  Archive,
  Check,
  Copy,
  FolderOpen,
  SlidersHorizontal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  PROJECT_MODE_OPTIONS,
  type SidebarProjectGroup,
} from "@/lib/projects-api";
import type { Profile } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface ProjectSettingsSavePayload {
  displayName: string;
  instructions: string;
  notes: string;
  defaultMode: Profile;
}

interface ProjectSettingsDialogProps {
  project: SidebarProjectGroup | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (
    workspaceDir: string,
    payload: ProjectSettingsSavePayload
  ) => Promise<void>;
}

const MAX_DISPLAY_NAME = 120;
const MAX_INSTRUCTIONS = 16_000;
const MAX_NOTES = 4_000;

interface ProjectSettingsFormProps {
  project: SidebarProjectGroup;
  onClose: () => void;
  onSave: (
    workspaceDir: string,
    payload: ProjectSettingsSavePayload
  ) => Promise<void>;
}

function ProjectSettingsForm({
  project,
  onClose,
  onSave,
}: ProjectSettingsFormProps) {
  const [displayName, setDisplayName] = useState(project.displayName);
  const [defaultMode, setDefaultMode] = useState<Profile>(project.defaultMode);
  const [instructions, setInstructions] = useState(project.instructions);
  const [notes, setNotes] = useState(project.notes);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(project.workspaceDir);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const trimmedName = displayName.trim();
    if (trimmedName.length > MAX_DISPLAY_NAME) {
      setErrorMsg(`项目显示名称不能超过 ${MAX_DISPLAY_NAME} 个字符。`);
      return;
    }
    if (instructions.length > MAX_INSTRUCTIONS) {
      setErrorMsg(`项目系统指令不能超过 ${MAX_INSTRUCTIONS} 个字符。`);
      return;
    }
    if (notes.length > MAX_NOTES) {
      setErrorMsg(`项目备注不能超过 ${MAX_NOTES} 个字符。`);
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await onSave(project.workspaceDir, {
        displayName: trimmedName,
        instructions,
        notes,
        defaultMode,
      });
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "保存项目设置失败，请重试。"
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col max-h-[85vh]">
      <DialogHeader className="border-b border-border px-5 py-4 text-left">
        <div className="flex items-center gap-2 pr-6">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-brand/12 text-brand">
            <SlidersHorizontal className="size-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <DialogTitle className="text-base">项目设置</DialogTitle>
              {project.archived && (
                <Badge
                  variant="secondary"
                  className="h-4 gap-1 px-1.5 text-[10px]"
                >
                  <Archive className="size-2.5" />
                  已归档
                </Badge>
              )}
            </div>
            <DialogDescription className="text-xs mt-0.5">
              配置项目显示名称、默认分析模式与专属系统指令。
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Project Workspace Path info card */}
        <div className="rounded-xl border border-border bg-card/70 px-3.5 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <FolderOpen className="size-3.5" />
              本地项目目录
            </span>
            <div className="flex items-center gap-1.5">
              <Badge
                variant="secondary"
                className="h-4 px-1.5 text-[10px] font-mono"
              >
                {project.items.length} 个会话
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="size-6 text-muted-foreground hover:text-foreground"
                onClick={handleCopyPath}
                aria-label="复制项目路径"
                title={copiedPath ? "已复制路径" : "复制项目路径"}
              >
                {copiedPath ? (
                  <Check className="size-3 text-emerald-500" />
                ) : (
                  <Copy className="size-3" />
                )}
              </Button>
            </div>
          </div>
          <p
            className="break-all font-mono text-[11px] leading-relaxed text-foreground/90 select-text"
            data-testid="project-settings-path"
          >
            {project.workspaceDir}
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {errorMsg}
          </div>
        )}

        {/* Display Name / Alias */}
        <div className="space-y-1.5">
          <label
            htmlFor="project-display-name"
            className="block text-xs font-medium text-foreground"
          >
            项目显示名称
          </label>
          <Input
            id="project-display-name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={project.defaultName || "输入项目别名"}
            maxLength={MAX_DISPLAY_NAME}
            disabled={saving}
            className="h-9 text-sm"
            data-testid="project-settings-name-input"
          />
          <p className="text-[11px] text-muted-foreground">
            留空则默认使用目录名称「{project.defaultName}」，不会修改磁盘上的文件夹名。
          </p>
        </div>

        {/* Default Mode Selector */}
        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-foreground">
            新对话默认模式
          </span>
          <div className="grid grid-cols-2 gap-2">
            {PROJECT_MODE_OPTIONS.map((opt) => {
              const selected = defaultMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={saving}
                  onClick={() => setDefaultMode(opt.value)}
                  aria-pressed={selected}
                  data-testid={`project-mode-${opt.value}`}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer",
                    selected
                      ? "border-brand bg-brand/10 text-foreground"
                      : "border-border bg-card/50 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-medium text-foreground">
                      {opt.label}
                    </span>
                    {selected && (
                      <Check className="size-3.5 shrink-0 text-brand" />
                    )}
                  </div>
                  <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
                    {opt.description}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Project-Level System Instructions */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="project-instructions"
              className="text-xs font-medium text-foreground"
            >
              项目系统指令（可选）
            </label>
            <span className="font-mono text-[10px] text-muted-foreground">
              {instructions.length} / {MAX_INSTRUCTIONS}
            </span>
          </div>
          <Textarea
            id="project-instructions"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="例如：始终使用中文输出报告；建模优先采用 5 折交叉验证；禁止修改 raw/ 目录中的原始数据。"
            rows={4}
            maxLength={MAX_INSTRUCTIONS}
            disabled={saving}
            className="min-h-24 text-xs leading-relaxed"
            data-testid="project-settings-instructions-input"
          />
          <p className="text-[11px] text-muted-foreground">
            保存后将自动附加到此项目会话的智能体系统提示中。
          </p>
        </div>

        {/* Project Notes */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="project-notes"
              className="text-xs font-medium text-foreground"
            >
              项目备注（可选）
            </label>
            <span className="font-mono text-[10px] text-muted-foreground">
              {notes.length} / {MAX_NOTES}
            </span>
          </div>
          <Textarea
            id="project-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="记录数据来源、评估指标或实验目标等项目备忘…"
            rows={2}
            maxLength={MAX_NOTES}
            disabled={saving}
            className="min-h-16 text-xs leading-relaxed"
            data-testid="project-settings-notes-input"
          />
        </div>
      </div>

      <DialogFooter className="mx-0 mb-0 px-5 py-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={onClose}
        >
          取消
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={saving}
          data-testid="project-settings-save-btn"
        >
          {saving ? "保存中…" : "保存设置"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ProjectSettingsDialog({
  project,
  open,
  onOpenChange,
  onSave,
}: ProjectSettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-lg p-0 gap-0 overflow-hidden"
        data-testid="project-settings-dialog"
      >
        {open && project && (
          <ProjectSettingsForm
            key={`${project.key}:${project.displayName}:${project.defaultMode}:${project.instructions}:${project.notes}`}
            project={project}
            onClose={() => onOpenChange(false)}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
