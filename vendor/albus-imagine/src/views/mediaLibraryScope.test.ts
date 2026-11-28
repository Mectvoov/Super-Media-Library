import { filterMediaLibraryScope } from "./mediaLibraryScope";

const paths = [
	"媒体库/图库/42-电影/组/图.jpg",
	"媒体库/图库/42-电影续集/组/图.jpg",
	"媒体库/作品/封面/42.jpg",
	"媒体库备份/图.jpg",
	"其它/图.jpg",
];
const items = paths.map((path) => ({ originalFile: { path }, displayFile: { path: paths[2] } }));

test("matches a full work directory, not a same-prefix title or display cover", () => {
	expect(filterMediaLibraryScope(items, "媒体库/图库/42-电影")).toEqual([items[0]]);
});

test("matches library assets including covers, but not a sibling directory", () => {
	expect(filterMediaLibraryScope(items, "媒体库")).toEqual(items.slice(0, 3));
});

test("restores the original list on clear and leaves empty scopes empty", () => {
	expect(filterMediaLibraryScope(items)).toBe(items);
	expect(filterMediaLibraryScope(items, "媒体库/图库/不存在")).toEqual([]);
});
