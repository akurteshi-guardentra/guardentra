/**
 * Uploads several files one after another and adds each to the list as it
 * finishes.
 *
 * The list is read through `getList` just before each add, never captured up
 * front: a batch started from one screen render must not write back the list
 * as it was when the batch began, or each file would replace the one before it.
 * One file failing does not stop the others; failures come back by file name.
 */
export async function uploadEvidenceBatch<Uploaded>(input: {
  files: File[];
  uploadOne: (file: File) => Promise<Uploaded>;
  getList: () => Uploaded[];
  commitList: (next: Uploaded[], added: Uploaded) => void;
  describeError: (err: unknown) => string;
}): Promise<{ added: Uploaded[]; failures: string[] }> {
  const added: Uploaded[] = [];
  const failures: string[] = [];
  for (const file of input.files) {
    try {
      const uploaded = await input.uploadOne(file);
      input.commitList([...input.getList(), uploaded], uploaded);
      added.push(uploaded);
    } catch (err) {
      failures.push(`${file.name}: ${input.describeError(err)}`);
    }
  }
  return { added, failures };
}
