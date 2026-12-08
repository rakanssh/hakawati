import React from "react";
import {
  StoryCard,
  StoryCardInput,
  StorybookCategory,
} from "@/types/context.type";
import { CategoryFilter } from "./CategoryFilter";
import { StoryCard as StoryCardComponent } from "./StoryCard";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2, PlusIcon, SearchIcon, Sparkles } from "lucide-react";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { generateStoryCard } from "@/services/llm/storyCardGenerator";
import { toast } from "sonner";
import { Trans, useLingui } from "@lingui/react/macro";
import { splitScenarioTriggers } from "@/lib/scenario-questions";

export type StorybookEditorProps = {
  scenarioMode?: boolean;
  entries: StoryCard[];
  onAdd: (input: StoryCardInput) => void;
  onUpdate: (id: string, update: Partial<StoryCard>) => void;
  onRemove: (id: string) => void;
  activeCardIds?: ReadonlySet<string>;
  newCardTitle?: string | null;
  onNewCardOpen?: () => void;
};

type EntryFormData = {
  title: string;
  content: string;
  triggers: string;
  category: StorybookCategory;
  isPinned: boolean;
};

export function StorybookEditor({
  scenarioMode = false,
  entries,
  onAdd,
  onUpdate,
  onRemove,
  activeCardIds,
  newCardTitle,
  onNewCardOpen,
}: StorybookEditorProps): React.JSX.Element {
  const { t } = useLingui();
  const CATEGORY_OPTIONS = [
    { value: StorybookCategory.CHARACTER, label: t`Character` },
    { value: StorybookCategory.THING, label: t`Thing` },
    { value: StorybookCategory.PLACE, label: t`Place` },
    { value: StorybookCategory.CONCEPT, label: t`Concept` },
    { value: StorybookCategory.UNCATEGORIZED, label: t`Uncategorized` },
  ];
  const [selectedCategory, setSelectedCategory] =
    React.useState<StorybookCategory | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [titlePrefilled, setTitlePrefilled] = React.useState(false);
  const [editingEntry, setEditingEntry] = React.useState<StoryCard | null>(
    null,
  );
  const [formData, setFormData] = React.useState<EntryFormData>({
    title: "",
    content: "",
    triggers: "",
    category: StorybookCategory.UNCATEGORIZED,
    isPinned: false,
  });
  const [query, setQuery] = React.useState("");
  const [isGenerating, setIsGenerating] = React.useState(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const utilityConfig = useSettingsStore((s) => s.modelRoles.utility);

  React.useEffect(() => {
    if (newCardTitle == null) return;
    setEditingEntry(null);
    setFormData({
      title: newCardTitle,
      content: "",
      triggers: "",
      category: StorybookCategory.UNCATEGORIZED,
      isPinned: false,
    });
    setTitlePrefilled(true);
    setDialogOpen(true);
    onNewCardOpen?.();
  }, [newCardTitle, onNewCardOpen]);

  // Filter entries by selected category and search text
  const filteredEntries = React.useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return entries.filter(
      (entry) =>
        (!selectedCategory || entry.category === selectedCategory) &&
        (!needle ||
          [entry.title, entry.content, ...entry.triggers].some((text) =>
            text.toLocaleLowerCase().includes(needle),
          )),
    );
  }, [entries, selectedCategory, query]);

  // Organize entries: pinned first, then by category
  const organizedEntries = React.useMemo(() => {
    const pinned = filteredEntries.filter((e) => e.isPinned);
    const unpinned = filteredEntries.filter((e) => !e.isPinned);
    return [...pinned, ...unpinned];
  }, [filteredEntries]);

  const handleOpenDialog = (entry?: StoryCard) => {
    if (entry) {
      setEditingEntry(entry);
      setFormData({
        title: entry.title,
        content: entry.content,
        triggers: entry.triggers.join(", "),
        category: entry.category,
        isPinned: entry.isPinned,
      });
    } else {
      setEditingEntry(null);
      setFormData({
        title: "",
        content: "",
        triggers: "",
        category: selectedCategory || StorybookCategory.UNCATEGORIZED,
        isPinned: false,
      });
    }
    setTitlePrefilled(false);
    setDialogOpen(true);
  };

  const handleCloseDialog = () => {
    setDialogOpen(false);
    setEditingEntry(null);
    if (abortRef.current) {
      abortRef.current.abort();
    }
  };

  const handleSubmit = () => {
    const triggers = (
      scenarioMode
        ? splitScenarioTriggers(formData.triggers)
        : formData.triggers.split(",")
    )
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    if (editingEntry) {
      onUpdate(editingEntry.id, {
        title: formData.title,
        content: formData.content,
        triggers,
        category: formData.category,
        isPinned: formData.isPinned,
      });
    } else {
      onAdd({
        title: formData.title,
        content: formData.content,
        triggers,
        category: formData.category,
        isPinned: formData.isPinned,
      });
    }
    handleCloseDialog();
  };

  const handlePin = (id: string, pinned: boolean) => {
    onUpdate(id, { isPinned: pinned });
  };

  const handleAutofill = async () => {
    if (!formData.title.trim()) return;
    if (!isModelRoleConfigured(utilityConfig)) {
      toast.error("No utility model selected. Choose one in Settings.");
      return;
    }

    // Abort any existing request
    if (abortRef.current) {
      abortRef.current.abort();
    }
    abortRef.current = new AbortController();

    setIsGenerating(true);

    try {
      const result = await generateStoryCard(
        formData.title.trim(),
        abortRef.current.signal,
      );

      setFormData((prev) => ({
        ...prev,
        content: result.content,
        triggers: result.triggers.join(", "),
        category: result.category,
      }));
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        return; // Ignore abort errors
      }
      toast.error(
        e instanceof Error ? e.message : "Failed to generate story card",
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const canAutofill =
    isModelRoleConfigured(utilityConfig) &&
    formData.title.trim().length > 0 &&
    !isGenerating;

  const isFormValid =
    formData.title.trim().length > 0 && formData.content.trim().length > 0;

  return (
    <div className="@container flex flex-col gap-4">
      <div className="flex flex-col items-start justify-between gap-3 @2xl:flex-row @2xl:items-center">
        <CategoryFilter
          selectedCategory={selectedCategory}
          onCategoryChange={setSelectedCategory}
        />
        <div className="flex w-full items-center gap-2 @2xl:w-auto">
          <div className="relative min-w-0 flex-1 @2xl:w-56 @2xl:flex-none">
            <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t`Search cards`}
              aria-label={t`Search cards`}
              className="ps-8"
            />
          </div>
          <Button onClick={() => handleOpenDialog()} aria-label={t`Add entry`}>
            <PlusIcon />
            <span>
              <Trans>Add</Trans>
            </span>
          </Button>
        </div>
      </div>

      {/* Entries Grid */}
      {organizedEntries.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2 @2xl:gap-4">
          {organizedEntries.map((entry) => (
            <StoryCardComponent
              key={entry.id}
              entry={entry}
              onRemove={onRemove}
              onPin={handlePin}
              onEdit={handleOpenDialog}
              active={activeCardIds?.has(entry.id)}
            />
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <p className="text-muted-foreground text-sm">
            {query.trim() ? (
              <Trans>No cards match your search.</Trans>
            ) : selectedCategory ? (
              <Trans>
                No entries in <param>{selectedCategory}</param> category
              </Trans>
            ) : (
              <Trans>No entries yet.</Trans>
            )}
          </p>
        </div>
      )}

      {/* Add/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent
          className="max-w-2xl max-h-[90vh] overflow-y-auto"
          // A prefilled title needs no typing; skip the phone keyboard.
          onOpenAutoFocus={
            titlePrefilled ? (event) => event.preventDefault() : undefined
          }
        >
          <DialogHeader>
            <DialogTitle>
              {editingEntry ? (
                <Trans>Edit Entry</Trans>
              ) : (
                <Trans>Add Entry</Trans>
              )}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="title">
                <Trans>Title</Trans>
              </Label>
              <div className="flex gap-2">
                <Input
                  id="title"
                  value={formData.title}
                  onChange={(e) =>
                    setFormData({ ...formData, title: e.target.value })
                  }
                  placeholder={t`Entry title`}
                  className="flex-1"
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleAutofill}
                  disabled={!canAutofill}
                  title={
                    isModelRoleConfigured(utilityConfig)
                      ? "Generate content with AI"
                      : "No utility model selected"
                  }
                >
                  {isGenerating ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  <span className="ml-1">
                    <Trans>Autofill</Trans>
                  </span>
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="content">
                <Trans>Content</Trans>
              </Label>
              <Textarea
                id="content"
                value={formData.content}
                onChange={(e) =>
                  setFormData({ ...formData, content: e.target.value })
                }
                placeholder={t`Entry content`}
                rows={6}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="triggers">
                <Trans>Triggers (comma-separated)</Trans>
              </Label>
              <Input
                id="triggers"
                value={formData.triggers}
                onChange={(e) =>
                  setFormData({ ...formData, triggers: e.target.value })
                }
                placeholder={t`trigger1, trigger2, trigger3`}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="category">
                <Trans>Category</Trans>
              </Label>
              <Select
                value={formData.category}
                onValueChange={(value) =>
                  setFormData({
                    ...formData,
                    category: value as StorybookCategory,
                  })
                }
              >
                <SelectTrigger id="category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORY_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={handleCloseDialog}>
              <Trans>Cancel</Trans>
            </Button>
            <Button onClick={handleSubmit} disabled={!isFormValid}>
              {editingEntry ? (
                <Trans>Save Changes</Trans>
              ) : (
                <Trans>Add Entry</Trans>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
