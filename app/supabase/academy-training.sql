-- Academy practice ("תרגול"). Run once when the feature is released.
-- Team members read the texts, only the admin changes them. Personal results use the existing private/{self} rule.
insert into public.rules(pattern,read,write)
select 'train','interact','admin' where not exists (select 1 from public.rules where pattern='train');
-- The texts themselves are course material and are not kept in this public repo.
-- They are uploaded separately as the document docs "train/content".
