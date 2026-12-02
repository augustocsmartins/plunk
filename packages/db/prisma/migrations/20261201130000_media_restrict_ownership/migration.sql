-- Media follows TryPost: a row that still exists blocks the deletion of its post, idea or workspace (restrict);
-- the application deletes the rows first (DeleteMedia) and removes the files after commit.
ALTER TABLE "medias" DROP CONSTRAINT "medias_workspaceId_fkey";
ALTER TABLE "medias" DROP CONSTRAINT "medias_postId_fkey";
ALTER TABLE "medias" DROP CONSTRAINT "medias_ideaId_fkey";

ALTER TABLE "medias" ADD CONSTRAINT "medias_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "medias" ADD CONSTRAINT "medias_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "medias" ADD CONSTRAINT "medias_ideaId_fkey" FOREIGN KEY ("ideaId") REFERENCES "ideas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One owner at most (post, idea or feed item) and always a workspace: no row with two owners or with none
-- (TryPost MediaOwnershipModelTest). A row with only a workspace is a temporary upload or library file.
ALTER TABLE "medias" ADD CONSTRAINT "medias_single_owner_check"
  CHECK (num_nonnulls("postId", "ideaId", "rssFeedItemId") <= 1 AND "workspaceId" IS NOT NULL);

-- The row's workspace is its owner's workspace (a post or idea of another workspace is rejected).
CREATE FUNCTION "medias_owner_workspace_guard"() RETURNS trigger AS $$
DECLARE
  owner_workspace text;
BEGIN
  IF NEW."postId" IS NOT NULL THEN
    SELECT "workspaceId" INTO owner_workspace FROM "posts" WHERE "id" = NEW."postId";
  ELSIF NEW."ideaId" IS NOT NULL THEN
    SELECT "workspaceId" INTO owner_workspace FROM "ideas" WHERE "id" = NEW."ideaId";
  ELSE
    RETURN NEW;
  END IF;
  IF FOUND AND owner_workspace IS DISTINCT FROM NEW."workspaceId" THEN
    RAISE EXCEPTION 'media workspace differs from its owner workspace' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "medias_owner_workspace_guard"
  BEFORE INSERT OR UPDATE OF "workspaceId", "postId", "ideaId" ON "medias"
  FOR EACH ROW EXECUTE FUNCTION "medias_owner_workspace_guard"();
