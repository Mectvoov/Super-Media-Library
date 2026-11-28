// Use the underlying attachment path, not its display cover or note title.
export function filterMediaLibraryScope<T extends { originalFile: { path: string } }>(
	images: T[],
	folder?: string,
): T[] {
	return folder ? images.filter((image) => image.originalFile.path.startsWith(`${folder}/`)) : images;
}
