import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getTaskCode } from '../../api/tasks';
import { buildFileTree, collectFilePaths, type TreeNode } from '../../lib/buildFileTree';
import FileTree from '../FileTree';
import { ErrorState } from '../Common/ErrorState';
import LoaderOverlay from '../Common/LoadingState';
import type { ImportedFile } from './ImportFilesModal';
import styles from './ImportFilesModal.module.css';

type Selection = Record<string, ImportedFile>;

type TaskFilesProps = {
  taskId: string;
  /** Suffix used if an imported file clashes, e.g. "html_day1_task2". */
  label: string;
  /** Selected files of all tasks, keyed by `${taskId}:${path}`. */
  selection: Selection;
  setSelection: Dispatch<SetStateAction<Selection>>;
};

function folderPaths(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) =>
    node.type === 'folder' ? [node.path, ...folderPaths(node.children)] : []
  );
}

export default function TaskFiles({ taskId, label, selection, setSelection }: TaskFilesProps) {
  const query = useQuery({
    queryKey: ['import-files', 'task-code', taskId],
    queryFn: () => getTaskCode(taskId),
  });
  const files = useMemo(() => query.data?.files ?? [], [query.data]);
  const nodes = useMemo(() => buildFileTree(files.map((file) => file.path)), [files]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const expanded = useMemo(
    () => new Set(folderPaths(nodes).filter((path) => !collapsed.has(path))),
    [nodes, collapsed]
  );
  const selectedPaths = useMemo(
    () =>
      new Set(
        files.filter((file) => `${taskId}:${file.path}` in selection).map((file) => file.path)
      ),
    [files, selection, taskId]
  );

  function apply(paths: string[], select: boolean) {
    const byPath = new Map(files.map((file) => [file.path, file]));
    setSelection((previous) => {
      const next = { ...previous };
      for (const path of paths) {
        const key = `${taskId}:${path}`;
        const file = byPath.get(path);
        if (select && file) next[key] = { path, content: file.content, label };
        else delete next[key];
      }
      return next;
    });
  }

  function toggleNode(node: TreeNode) {
    const paths = collectFilePaths(node);
    apply(
      paths,
      paths.some((path) => !selectedPaths.has(path))
    );
  }

  function toggleFolder(path: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  if (query.isLoading) {
    return (
      <div className={styles.treeWrap}>
        <LoaderOverlay label="Loading files…" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <ErrorState
        message="Could not load this task's files."
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (files.length === 0) return <p className={styles.emptyState}>No saved files.</p>;

  const allSelected = selectedPaths.size === files.length;

  return (
    <div className={styles.treeWrap}>
      <button
        type="button"
        className={styles.selectAll}
        onClick={() =>
          apply(
            files.map((file) => file.path),
            !allSelected
          )
        }
      >
        {allSelected ? 'Deselect all' : 'Select all'}
      </button>
      <FileTree
        nodes={nodes}
        activePath={null}
        expandedFolders={expanded}
        onOpenFile={(path) => apply([path], !selectedPaths.has(path))}
        onToggleFolder={toggleFolder}
        selectedPaths={selectedPaths}
        onToggleSelect={toggleNode}
      />
    </div>
  );
}
