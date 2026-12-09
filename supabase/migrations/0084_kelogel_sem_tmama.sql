-- A T mama fica fora do ciclo. O preço da oferta em destaque está abaixo do
-- equilíbrio e o dono pediu para não mexer nela, mesmo assim.

update kelogel_dips
set enabled = false, updated_at = now()
where seller_sku = 'KELOGEL-TMAMA';
