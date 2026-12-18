begin;
create unique index if not exists aptitude_learning_resources_seed_identity_idx
  on public.aptitude_learning_resources (category_id, website_name, url);
commit;
