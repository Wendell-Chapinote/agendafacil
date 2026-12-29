// /api/delete-account.js
// Exclui a conta de quem está logado (dono ou cliente) e os dados ligados a ela.
// Exigido pela Google Play: o usuário precisa conseguir apagar a própria conta.
//
// Segurança: a identidade vem SEMPRE do token de login (nunca de um id enviado
// pelo navegador), então ninguém consegue apagar a conta de outra pessoa.
// Precisa das variáveis SUPABASE_URL, SUPABASE_SERVICE_KEY e STRIPE_SECRET_KEY na Vercel.

function origemPermitida(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (origin === `https://${req.headers.host}`) return true;
  try { return new URL(origin).hostname.endsWith('.vercel.app'); } catch (e) { return false; }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido' });
  if (!origemPermitida(req)) return res.status(403).json({ error: 'Origem não autorizada' });

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SERVICE = process.env.SUPABASE_SERVICE_KEY;
  const STRIPE = process.env.STRIPE_SECRET_KEY;
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token || !SUPABASE_URL || !SERVICE) return res.status(400).json({ error: 'Requisição inválida' });

  const sbHeaders = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' };

  try {
    // 1) Quem está pedindo? (valida o token junto ao Supabase)
    const uResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SERVICE, Authorization: `Bearer ${token}` }
    });
    if (!uResp.ok) return res.status(401).json({ error: 'Sessão inválida' });
    const user = await uResp.json();
    const uid = user && user.id;
    if (!uid) return res.status(401).json({ error: 'Sessão inválida' });

    // 2) Se for dono: encerra a assinatura no Stripe agora
    const nResp = await fetch(`${SUPABASE_URL}/rest/v1/negocios?dono_id=eq.${uid}&select=id`, { headers: sbHeaders });
    const negocios = nResp.ok ? await nResp.json() : [];
    for (const n of negocios) {
      const aResp = await fetch(`${SUPABASE_URL}/rest/v1/assinaturas?negocio_id=eq.${n.id}&select=stripe_subscription_id`, { headers: sbHeaders });
      const as = aResp.ok ? await aResp.json() : [];
      const subId = as[0] && as[0].stripe_subscription_id;
      if (subId && STRIPE) {
        // libera agenda de planos pendentes e cancela a assinatura
        await fetch(`https://api.stripe.com/v1/subscriptions/${subId}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${STRIPE}` }
        }).catch(() => {});
      }
    }

    // 3) Se for cliente: anonimiza os agendamentos (a barbearia mantém o histórico
    //    sem dados pessoais) e remove bloqueios ligados a ele
    await fetch(`${SUPABASE_URL}/rest/v1/agendamentos?cliente_id=eq.${uid}`, {
      method: 'PATCH', headers: sbHeaders,
      body: JSON.stringify({ cliente_id: null, cliente_nome: 'Cliente removido', cliente_tel: null, cliente_email: null })
    });
    await fetch(`${SUPABASE_URL}/rest/v1/bloqueios?cliente_id=eq.${uid}`, { method: 'DELETE', headers: sbHeaders });
    await fetch(`${SUPABASE_URL}/rest/v1/clientes?id=eq.${uid}`, { method: 'DELETE', headers: sbHeaders });

    // 4) Apaga as fotos da pasta do usuário
    const lResp = await fetch(`${SUPABASE_URL}/storage/v1/object/list/imagens`, {
      method: 'POST', headers: sbHeaders, body: JSON.stringify({ prefix: uid, limit: 100 })
    });
    const files = lResp.ok ? await lResp.json() : [];
    if (Array.isArray(files) && files.length) {
      await fetch(`${SUPABASE_URL}/storage/v1/object/imagens`, {
        method: 'DELETE', headers: sbHeaders,
        body: JSON.stringify({ prefixes: files.map(f => `${uid}/${f.name}`) })
      });
    }

    // 5) Apaga o login (isso também apaga barbearia, profissionais, serviços,
    //    horários, agendamentos e assinatura, por cascata no banco)
    const dResp = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${uid}`, { method: 'DELETE', headers: sbHeaders });
    if (!dResp.ok) return res.status(500).json({ error: 'Não foi possível excluir a conta' });

    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: 'Erro ao excluir a conta' });
  }
};
