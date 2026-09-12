-- ============================================================
-- 0010_sku_image.sql — Imagem principal do anúncio (Catalog Items API, images MAIN — o relatório de listagens vem sem image-url no BR)
-- Preenchida pelo job "listings". A tela Produtos mostra a miniatura.
-- ============================================================
alter table sku_map add column if not exists image_url text;
