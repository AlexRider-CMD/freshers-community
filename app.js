const config = window.APP_CONFIG ?? {};
const root = document.querySelector("#app");
const toast = document.querySelector("#toast");
const icons = { feed: "⌂", chat: "◌", contact: "✉", profile: "◎", admin: "▦" };
let supabase;
let session;
let profile;
let page = "feed";
let adminTab = "members";
let activeConversation = null;
let realtimeChannel = null;
let posts = [];
let theme = localStorage.getItem("orbit-theme") || "light";

function notify(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(notify.timeout);
  notify.timeout = setTimeout(() => toast.classList.remove("show"), 3200);
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function formatTime(value) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function avatar(url, name) {
  const label = escapeHtml((name || "?").trim().slice(0, 1).toUpperCase());
  return url
    ? `<img class="avatar" src="${escapeHtml(url)}" alt="${escapeHtml(name || "Member")}" />`
    : `<span class="avatar" aria-label="${escapeHtml(name || "Member")}">${label}</span>`;
}

function header() {
  return `<header class="topbar"><div class="brand"><span class="brand-mark">o</span> orbit</div><div class="top-actions">
    <button class="icon-button" data-action="theme" title="Toggle theme" aria-label="Toggle theme">${theme === "light" ? "☾" : "☀"}</button>
    ${avatar(profile?.avatar_url, profile?.name || "Member")}
  </div></header>`;
}

function navItem(key, label) {
  return `<button class="nav-item ${page === key ? "active" : ""}" data-page="${key}"><span class="nav-icon">${icons[key]}</span><span>${label}</span></button>`;
}

function shell(content, right = "") {
  document.body.classList.toggle("dark", theme === "dark");
  const adminLink = profile?.role === "admin" ? navItem("admin", "Admin panel") : "";
  root.innerHTML = `${header()}<div class="shell" style="padding-top:0"><div class="layout">
    <aside class="sidebar">${navItem("feed", "Community feed")}${navItem("chat", "Group chat")}${navItem("contact", "Contact admin")}${navItem("profile", "My profile")}${adminLink}
    <div class="sidebar-caption">Your community</div><span class="topic">Karnataka</span><span class="topic">Freshers</span><span class="topic">Build together</span></aside>
    <main class="main-column">${content}</main><aside class="right-column">${right}</aside></div></div>
    <nav class="mobile-nav">${navItem("feed", "Feed")}${navItem("chat", "Chat")}${navItem("contact", "Contact")}${navItem("profile", "Profile")}</nav>`;
  root.querySelectorAll("[data-page]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.page)));
  root.querySelector('[data-action="theme"]')?.addEventListener("click", toggleTheme);
  root.querySelectorAll('a[target="_blank"]').forEach((link) => link.setAttribute("rel", "noopener noreferrer"));
}

function authPage(message = "") {
  document.body.classList.toggle("dark", theme === "dark");
  root.innerHTML = `<div class="auth-wrap"><section class="auth-card">
    <div class="brand"><span class="brand-mark">o</span> orbit</div>
    <h1>Find your people.</h1><p class="muted">A community for freshers to grow, share, and build together.</p>
    <button class="button ghost" id="google-auth" style="width:100%">Continue with Google</button>
    <div class="divider">or continue with email</div>
    <form id="auth-form" class="form-stack">
      <label><span class="muted">Email</span><input class="field" name="email" type="email" autocomplete="email" required maxlength="254" /></label>
      <label><span class="muted">Password</span><input class="field" name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128" /></label>
      <button class="button" type="submit" id="auth-submit">Sign in</button>
    </form>
    <button class="text-button" id="auth-mode">New here? Create an account</button>
    ${message ? `<p class="error">${escapeHtml(message)}</p>` : ""}
    <p class="muted" style="font-size:12px;margin:18px 0 0">By continuing, you agree to keep this community kind and welcoming.</p>
  </section></div>`;
  let signup = false;
  const form = root.querySelector("#auth-form");
  root.querySelector("#auth-mode").onclick = () => {
    signup = !signup;
    root.querySelector("#auth-submit").textContent = signup ? "Create account" : "Sign in";
    root.querySelector("#auth-mode").textContent = signup ? "Already a member? Sign in" : "New here? Create an account";
  };
  root.querySelector("#google-auth").onclick = async () => {
    const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin } });
    if (error) notify(error.message);
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const email = String(data.get("email")).trim();
    const password = String(data.get("password"));
    const result = signup
      ? await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } })
      : await supabase.auth.signInWithPassword({ email, password });
    if (result.error) return notify(result.error.message);
    if (signup && !result.data.session) return notify("Check your email to confirm your account, then sign in.");
    if (result.data.session) await loadUser(result.data.session);
  };
}

async function loadUser(nextSession) {
  session = nextSession;
  if (!session) {
    profile = null;
    if (realtimeChannel) await supabase.removeChannel(realtimeChannel);
    realtimeChannel = null;
    authPage();
    return;
  }
  const { data, error } = await supabase.from("profiles").select("*").eq("id", session.user.id).single();
  if (error) {
    notify("Could not load your profile. Please refresh and try again.");
    console.error(error);
    return authPage();
  }
  profile = data;
  if (profile.banned) {
    await supabase.auth.signOut();
    return authPage("This account has been suspended. Contact the community administrator.");
  }
  if (!profile.name || !profile.college) return renderProfile(true);
  navigate(page);
}

async function navigate(nextPage) {
  if (!session) return authPage();
  if (nextPage === "admin" && profile?.role !== "admin") {
    notify("Admin access required.");
    return navigate("feed");
  }
  page = nextPage;
  if (realtimeChannel) {
    await supabase.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
  if (page === "feed") return renderFeed();
  if (page === "chat") return renderChat();
  if (page === "contact") return renderContact();
  if (page === "profile") return renderProfile(false);
  if (page === "admin") return renderAdmin();
}

function renderFeed() {
  shell(`<div class="intro"><h1>Your community, in motion.</h1><p>Share an opportunity, a spark, or something you’re building.</p></div>
    <section class="card composer"><div>${avatar(profile.avatar_url, profile.name)}</div><div class="composer-body">
      <form id="post-form"><textarea name="body" placeholder="What’s on your mind, ${escapeHtml(profile.name.split(" ")[0])}?" maxlength="3000" aria-label="Write a post"></textarea>
        <input class="field hidden" name="link" type="url" placeholder="https://..." maxlength="2048" />
        <label class="upload-note"><input type="file" id="post-image" accept="image/*" /> Add a photo <span>(optional, max 1 MB after compression)</span></label>
        <button class="text-button" id="add-post-link" type="button">Add a link</button>
        <div class="composer-actions"><span class="muted" id="post-image-status"></span><button class="button" type="submit">Share post</button></div>
      </form></div></section><div id="feed-list"><div class="card empty">Loading community posts…</div></div>`,
    `<section class="card"><h2>Community pulse</h2><p class="muted">Good things grow when they’re shared.</p><div class="stats"><div class="stat"><strong>01</strong><span>Community</span></div><div class="stat"><strong>∞</strong><span>Possibilities</span></div></div></section>
    <section class="card"><h2>Popular topics</h2><span class="topic">First job</span><span class="topic">Projects</span><span class="topic">Referrals</span><span class="topic">College life</span></section>`);
  const form = root.querySelector("#post-form");
  const imageInput = root.querySelector("#post-image");
  imageInput.onchange = () => root.querySelector("#post-image-status").textContent = imageInput.files[0]?.name || "";
  root.querySelector("#add-post-link").onclick = () => {
    const linkInput = form.querySelector('[name="link"]');
    linkInput.classList.toggle("hidden");
    if (!linkInput.classList.contains("hidden")) linkInput.focus();
  };
  form.onsubmit = (event) => createPost(event, form, imageInput);
  loadPosts();
}

async function loadPosts() {
  const { data, error } = await supabase.from("posts").select("*, profiles!posts_author_id_fkey(id,name,college,avatar_url), post_likes(user_id), comments(id,body,created_at,author_id,profiles!comments_author_id_fkey(name,avatar_url))").order("created_at", { ascending: false }).limit(50);
  const container = root.querySelector("#feed-list");
  if (!container) return;
  if (error) {
    container.innerHTML = `<section class="card empty">Could not load posts. Please try again.</section>`;
    console.error(error);
    return;
  }
  posts = data || [];
  container.innerHTML = posts.length ? posts.map(postCard).join("") : `<section class="card empty"><div class="empty-icon">✳</div><h2>A fresh start</h2><p class="muted">Be the first to share something with your community.</p></section>`;
  container.querySelectorAll("[data-like]").forEach((button) => button.onclick = () => toggleLike(button.dataset.like));
  container.querySelectorAll("[data-edit-post]").forEach((button) => button.onclick = () => editPost(button.dataset.editPost));
  container.querySelectorAll("[data-delete-post]").forEach((button) => button.onclick = () => deletePost(button.dataset.deletePost));
  container.querySelectorAll("[data-comment-form]").forEach((form) => form.onsubmit = (event) => addComment(event, form));
  container.querySelectorAll("[data-delete-comment]").forEach((button) => button.onclick = () => deleteComment(button.dataset.deleteComment));
}

function postCard(post) {
  const author = post.profiles || {};
  const own = post.author_id === session.user.id;
  const liked = (post.post_likes || []).some((like) => like.user_id === session.user.id);
  const comments = (post.comments || []).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const linkHtml = post.link_url ? `<a class="post-link" href="${escapeHtml(post.link_url)}" target="_blank">${escapeHtml(post.link_url)}</a>` : "";
  const imageHtml = post.image_url ? `<img class="post-image" src="${escapeHtml(post.image_url)}" alt="Post attachment" loading="lazy" />` : "";
  const commentHtml = comments.map((comment) => `<div class="comment">${avatar(comment.profiles?.avatar_url, comment.profiles?.name)} <strong>${escapeHtml(comment.profiles?.name || "Member")}</strong> ${escapeHtml(comment.body)}${(comment.author_id === session.user.id || profile.role === "admin") ? ` <button class="text-button" data-delete-comment="${comment.id}" aria-label="Delete comment">Delete</button>` : ""}</div>`).join("");
  return `<article class="card"><div class="post-head">${avatar(author.avatar_url, author.name)}<div class="post-meta"><strong>${escapeHtml(author.name || "Member")}</strong><small>${escapeHtml(author.college || "Freshers community")}</small></div><span class="timestamp">${escapeHtml(formatTime(post.created_at))}</span></div>
    ${post.body ? `<div class="post-content">${escapeHtml(post.body)}</div>` : ""}${imageHtml}${linkHtml}
    <div class="post-actions"><button class="action ${liked ? "liked" : ""}" data-like="${post.id}">${liked ? "♥ Liked" : "♡ Like"} · ${(post.post_likes || []).length}</button><span class="action">◷ ${comments.length} comments</span>${own ? `<button class="action" data-edit-post="${post.id}">Edit</button>` : ""}${own || profile.role === "admin" ? `<button class="action" data-delete-post="${post.id}">Delete</button>` : ""}</div>
    ${commentHtml}<form class="comment-form" data-comment-form="${post.id}"><input class="field" name="body" placeholder="Write a comment…" maxlength="1000" required /><button class="button secondary">Send</button></form></article>`;
}

async function compressImage(file, maxDimension, maxBytes) {
  if (!file || !file.type.startsWith("image/")) throw new Error("Choose a valid image.");
  const image = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  for (const type of ["image/webp", "image/jpeg"]) {
    for (let quality = 0.88; quality >= 0.35; quality -= 0.08) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      if (blob?.size <= maxBytes) return { blob, type };
    }
  }
  throw new Error("Could not compress this image below the upload limit.");
}

async function uploadImage(file, bucket, path, maxDimension, maxBytes) {
  const { blob, type } = await compressImage(file, maxDimension, maxBytes);
  const ext = type === "image/webp" ? "webp" : "jpg";
  const key = `${path}.${ext}`;
  const { error } = await supabase.storage.from(bucket).upload(key, blob, { upsert: true, contentType: type, cacheControl: "3600" });
  if (error) throw error;
  const { data } = supabase.storage.from(bucket).getPublicUrl(key);
  return { url: `${data.publicUrl}?v=${Date.now()}`, key };
}

async function createPost(event, form, input) {
  event.preventDefault();
  const data = new FormData(form);
  const body = String(data.get("body") || "").trim();
  const link = String(data.get("link") || "").trim();
  if (!body && !link && !input.files[0]) return notify("Add some text, a link, or an image first.");
  if (body.length > 3000 || (link && !/^https?:\/\//i.test(link))) return notify("Check the post text and link.");
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  let imageKey = null;
  try {
    let imageUrl = null;
    if (input.files[0]) {
      const uploaded = await uploadImage(input.files[0], "post-images", `${session.user.id}/${crypto.randomUUID()}`, 1600, 1024 * 1024);
      imageUrl = uploaded.url;
      imageKey = uploaded.key;
    }
    const { error } = await supabase.from("posts").insert({ author_id: session.user.id, body, link_url: link || null, image_url: imageUrl, image_path: imageKey });
    if (error) throw error;
    notify("Your post is live.");
    await loadPosts();
    form.reset();
  } catch (error) {
    if (imageKey) await supabase.storage.from("post-images").remove([imageKey]);
    notify(error.message || "Could not publish that post.");
  } finally { button.disabled = false; }
}

async function toggleLike(postId) {
  const existing = (posts.find((post) => post.id === postId)?.post_likes || []).find((like) => like.user_id === session.user.id);
  const result = existing
    ? await supabase.from("post_likes").delete().eq("post_id", postId).eq("user_id", session.user.id)
    : await supabase.from("post_likes").insert({ post_id: postId, user_id: session.user.id });
  if (result.error) return notify(result.error.message);
  loadPosts();
}

async function deletePost(id) {
  if (!confirm("Delete this post?")) return;
  const post = posts.find((item) => item.id === id);
  const { error } = await supabase.from("posts").delete().eq("id", id);
  if (error) return notify(error.message);
  if (post?.image_path) await supabase.storage.from("post-images").remove([post.image_path]);
  notify("Post deleted.");
  loadPosts();
}

async function editPost(id) {
  const post = posts.find((item) => item.id === id);
  if (!post) return;
  const body = prompt("Edit your post text:", post.body);
  if (body === null) return;
  if (body.length > 3000) return notify("Post text must be 3,000 characters or fewer.");
  const { error } = await supabase.from("posts").update({ body: body.trim() }).eq("id", id);
  if (error) return notify(error.message);
  notify("Post updated.");
  loadPosts();
}

async function addComment(event, form) {
  event.preventDefault();
  const body = String(new FormData(form).get("body") || "").trim();
  if (!body || body.length > 1000) return notify("Comments must be between 1 and 1,000 characters.");
  const { error } = await supabase.from("comments").insert({ post_id: form.dataset.commentForm, author_id: session.user.id, body });
  if (error) return notify(error.message);
  loadPosts();
}

async function deleteComment(id) {
  const { error } = await supabase.from("comments").delete().eq("id", id);
  if (error) return notify(error.message);
  loadPosts();
}

function renderProfile(setup) {
  page = "profile";
  shell(`<div class="intro"><h1>${setup ? "Let’s get to know you." : "Your profile"}</h1><p>${setup ? "A few details help your community find and connect with you." : "Your corner of the community."}</p></div>
    <section class="card"><form id="profile-form">
      <div class="profile-top">${avatar(profile.avatar_url, profile.name)}<div><label class="button secondary" for="avatar-file">Upload photo</label><input id="avatar-file" type="file" accept="image/*" hidden /><p class="upload-note">WebP or JPEG · 400 × 400 px max · under 100 KB</p></div></div>
      <div class="form-stack"><label><span class="muted">Name</span><input class="field" name="name" required maxlength="80" value="${escapeHtml(profile.name || "")}" /></label>
        <label><span class="muted">College</span><input class="field" name="college" required maxlength="120" value="${escapeHtml(profile.college || "")}" /></label>
        <label><span class="muted">Skills (separate with commas)</span><input class="field" name="skills" maxlength="300" value="${escapeHtml((profile.skills || []).join(", "))}" placeholder="Design, Python, Marketing" /></label>
      </div><button class="button" type="submit">${setup ? "Finish profile" : "Save profile"}</button>
      ${setup ? "" : '<button class="button ghost" type="button" id="sign-out" style="margin-left:8px">Sign out</button>'}
    </form></section>`);
  root.querySelector("#profile-form").onsubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") || "").trim();
    const college = String(form.get("college") || "").trim();
    const skills = String(form.get("skills") || "").split(",").map((skill) => skill.trim()).filter(Boolean).slice(0, 20);
    if (!name || !college) return notify("Name and college are required.");
    const { data, error } = await supabase.from("profiles").update({ name, college, skills }).eq("id", session.user.id).select().single();
    if (error) return notify(error.message);
    profile = data;
    notify("Profile saved.");
    if (setup) navigate("feed"); else renderProfile(false);
  };
  root.querySelector("#avatar-file").onchange = async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const oldPath = profile.avatar_path;
    try {
      const uploaded = await uploadImage(file, "avatars", `${session.user.id}/avatar`, 400, 100 * 1024);
      const { data, error } = await supabase.from("profiles").update({ avatar_url: uploaded.url, avatar_path: uploaded.key }).eq("id", session.user.id).select().single();
      if (error) throw error;
      profile = data;
      if (oldPath && oldPath !== uploaded.key) await supabase.storage.from("avatars").remove([oldPath]);
      notify("Profile photo updated.");
      renderProfile(setup);
    } catch (error) { notify(error.message || "Photo upload failed."); }
  };
  root.querySelector("#sign-out")?.addEventListener("click", async () => {
    const { error } = await supabase.auth.signOut();
    if (error) return notify(error.message);
    await loadUser(null);
  });
}

function renderChat() {
  shell(`<div class="intro"><h1>Community chat</h1><p>Small hellos can lead to big things.</p></div><section class="card"><div id="chat-list" class="chat-list">Loading messages…</div>
    <form id="chat-form" class="chat-compose"><input class="field" name="body" placeholder="Send a message to the community…" maxlength="2000" required /><button class="button">Send</button></form></section>`);
  const list = root.querySelector("#chat-list");
  const fetchMessages = async () => {
    const { data, error } = await supabase.from("group_messages").select("id,body,created_at,sender_id,profiles!group_messages_sender_id_fkey(name,avatar_url)").order("created_at", { ascending: true }).limit(100);
    if (!root.contains(list)) return;
    if (error) { list.textContent = "Could not load chat messages."; console.error(error); return; }
    list.innerHTML = (data || []).map((message) => `<div class="chat-message">${avatar(message.profiles?.avatar_url, message.profiles?.name)}<div class="bubble"><strong>${escapeHtml(message.profiles?.name || "Member")}</strong><p>${escapeHtml(message.body)}</p><small class="timestamp">${escapeHtml(formatTime(message.created_at))}${message.sender_id === session.user.id || profile.role === "admin" ? ` · <button class="text-button" data-delete-message="${message.id}">Delete</button>` : ""}</small></div></div>`).join("") || `<div class="empty muted">Start the conversation.</div>`;
    list.querySelectorAll("[data-delete-message]").forEach((button) => button.onclick = async () => {
      const { error: deleteError } = await supabase.from("group_messages").delete().eq("id", button.dataset.deleteMessage);
      if (deleteError) notify(deleteError.message);
    });
    list.scrollTop = list.scrollHeight;
  };
  root.querySelector("#chat-form").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get("body") || "").trim();
    if (!body || body.length > 2000) return;
    const { error } = await supabase.from("group_messages").insert({ sender_id: session.user.id, body });
    if (error) return notify(error.message);
    form.reset();
    fetchMessages();
  };
  fetchMessages();
  realtimeChannel = supabase.channel("community-group-chat")
    .on("postgres_changes", { event: "*", schema: "public", table: "group_messages" }, fetchMessages)
    .subscribe();
}

async function renderContact() {
  shell(`<div class="intro"><h1>Contact admin</h1><p>A private conversation for questions and support. Only you and the admin can see it.</p></div>
    <section class="card"><div id="private-list" class="chat-list">Loading your conversation…</div>
    <form id="private-form" class="chat-compose"><input class="field" name="body" placeholder="Write a private message…" maxlength="4000" required /><button class="button">Send</button></form></section>`);
  const list = root.querySelector("#private-list");
  const fetchMessages = async () => {
    const { data, error } = await supabase.from("admin_messages").select("id,body,created_at,sender_id,profiles!admin_messages_sender_id_fkey(name,avatar_url)").eq("member_id", session.user.id).order("created_at", { ascending: true }).limit(100);
    if (!root.contains(list)) return;
    if (error) { list.textContent = "Could not load your conversation."; console.error(error); return; }
    list.innerHTML = (data || []).map((message) => `<div class="chat-message">${avatar(message.profiles?.avatar_url, message.profiles?.name)}<div class="bubble"><strong>${message.sender_id === session.user.id ? "You" : "Community admin"}</strong><p>${escapeHtml(message.body)}</p><small class="timestamp">${escapeHtml(formatTime(message.created_at))}</small></div></div>`).join("") || `<div class="empty muted">No messages yet. Send the admin a note to start.</div>`;
    list.scrollTop = list.scrollHeight;
    const unread = (data || []).filter((item) => item.sender_id !== session.user.id).map((item) => item.id);
    if (unread.length) await supabase.from("admin_messages").update({ read_at: new Date().toISOString() }).in("id", unread);
  };
  root.querySelector("#private-form").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get("body") || "").trim();
    if (!body || body.length > 4000) return;
    const { error } = await supabase.from("admin_messages").insert({ member_id: session.user.id, sender_id: session.user.id, body });
    if (error) return notify(error.message);
    form.reset();
    fetchMessages();
  };
  await fetchMessages();
  realtimeChannel = supabase.channel(`private-admin-${session.user.id}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "admin_messages", filter: `member_id=eq.${session.user.id}` }, fetchMessages)
    .subscribe();
}

async function renderAdmin() {
  if (profile?.role !== "admin") return navigate("feed");
  shell(`<div class="intro"><h1>Admin dashboard</h1><p>Care for the community and keep things moving.</p></div>
    <section class="card"><div id="admin-stats" class="stats"><div class="stat"><strong>…</strong><span>Members</span></div><div class="stat"><strong>…</strong><span>Posts today</span></div><div class="stat"><strong>…</strong><span>Unread messages</span></div></div></section>
    <section class="card admin-grid"><nav class="admin-tabs">${["members", "posts", "chat", "inbox"].map((item) => `<button class="${adminTab === item ? "active" : ""}" data-admin-tab="${item}">${item[0].toUpperCase()}${item.slice(1)}</button>`).join("")}</nav><div id="admin-content">Loading…</div></section>`);
  root.querySelectorAll("[data-admin-tab]").forEach((button) => button.onclick = () => { adminTab = button.dataset.adminTab; renderAdmin(); });
  await loadAdminStats();
  if (!root.querySelector("#admin-content")) return;
  if (adminTab === "members") await adminMembers();
  if (adminTab === "posts") await adminPosts();
  if (adminTab === "chat") await adminChat();
  if (adminTab === "inbox") await adminInbox();
}

async function loadAdminStats() {
  const since = new Date(); since.setHours(0, 0, 0, 0);
  const [members, todayPosts, unread] = await Promise.all([
    supabase.from("profiles").select("id", { count: "exact", head: true }),
    supabase.from("posts").select("id", { count: "exact", head: true }).gte("created_at", since.toISOString()),
    supabase.from("admin_messages").select("id", { count: "exact", head: true }).is("read_at", null).neq("sender_id", session.user.id)
  ]);
  if (members.error || todayPosts.error || unread.error) {
    console.error(members.error || todayPosts.error || unread.error);
    return notify("Some admin statistics could not be loaded.");
  }
  const target = root.querySelector("#admin-stats");
  if (target) target.innerHTML = `<div class="stat"><strong>${members.count ?? 0}</strong><span>Total members</span></div><div class="stat"><strong>${todayPosts.count ?? 0}</strong><span>Posts today</span></div><div class="stat"><strong>${unread.count ?? 0}</strong><span>Unread messages</span></div>`;
}

async function adminMembers(search = "") {
  const { data, error } = await supabase.from("profiles").select("id,name,college,skills,avatar_url,role,banned,created_at").order("created_at", { ascending: false }).limit(200);
  const target = root.querySelector("#admin-content");
  if (!target) return;
  if (error) return target.textContent = "Could not load members.";
  const rows = (data || []).filter((member) => `${member.name} ${member.college} ${(member.skills || []).join(" ")}`.toLowerCase().includes(search.toLowerCase()));
  target.innerHTML = `<input id="member-search" class="field" placeholder="Search members by name, college, or skill" value="${escapeHtml(search)}" />
    <div>${rows.map((member) => `<div class="member-row">${avatar(member.avatar_url, member.name)}<div class="row-info"><strong>${escapeHtml(member.name || "New member")} ${member.role === "admin" ? "· Admin" : ""}</strong><small>${escapeHtml(member.college || "No college yet")}${member.banned ? " · Suspended" : ""}</small></div><div class="row-actions">${member.id !== session.user.id ? `<button class="button ghost" data-ban="${member.id}" data-banned="${member.banned}">${member.banned ? "Restore" : "Suspend"}</button>` : ""}</div></div>`).join("") || `<p class="muted">No matching members.</p>`}</div>`;
  target.querySelector("#member-search").oninput = (event) => {
    clearTimeout(adminMembers.timer);
    adminMembers.timer = setTimeout(() => adminMembers(event.target.value), 160);
  };
  target.querySelectorAll("[data-ban]").forEach((button) => button.onclick = async () => {
    const banned = button.dataset.banned !== "true";
    const { error: updateError } = await supabase.from("profiles").update({ banned }).eq("id", button.dataset.ban);
    if (updateError) return notify(updateError.message);
    notify(banned ? "Member suspended." : "Member restored.");
    adminMembers(search);
  });
}

async function adminPosts() {
  const { data, error } = await supabase.from("posts").select("id,body,created_at,profiles!posts_author_id_fkey(name)").order("created_at", { ascending: false }).limit(100);
  const target = root.querySelector("#admin-content");
  if (!target) return;
  if (error) return target.textContent = "Could not load posts.";
  target.innerHTML = (data || []).map((post) => `<div class="member-row"><div class="row-info"><strong>${escapeHtml(post.profiles?.name || "Member")} · ${escapeHtml(formatTime(post.created_at))}</strong><small>${escapeHtml(post.body || "Image or link post")}</small></div><button class="button danger" data-admin-delete-post="${post.id}">Delete</button></div>`).join("") || `<p class="muted">No posts yet.</p>`;
  target.querySelectorAll("[data-admin-delete-post]").forEach((button) => button.onclick = async () => {
    const { error: deleteError } = await supabase.from("posts").delete().eq("id", button.dataset.adminDeletePost);
    if (deleteError) return notify(deleteError.message);
    notify("Post deleted.");
    adminPosts();
  });
}

async function adminChat() {
  const { data, error } = await supabase.from("group_messages").select("id,body,created_at,profiles!group_messages_sender_id_fkey(name)").order("created_at", { ascending: false }).limit(100);
  const target = root.querySelector("#admin-content");
  if (!target) return;
  if (error) return target.textContent = "Could not load chat messages.";
  target.innerHTML = (data || []).map((message) => `<div class="member-row"><div class="row-info"><strong>${escapeHtml(message.profiles?.name || "Member")}</strong><small>${escapeHtml(message.body)} · ${escapeHtml(formatTime(message.created_at))}</small></div><button class="button danger" data-admin-delete-chat="${message.id}">Delete</button></div>`).join("") || `<p class="muted">No chat messages yet.</p>`;
  target.querySelectorAll("[data-admin-delete-chat]").forEach((button) => button.onclick = async () => {
    const { error: deleteError } = await supabase.from("group_messages").delete().eq("id", button.dataset.adminDeleteChat);
    if (deleteError) return notify(deleteError.message);
    adminChat();
  });
}

async function adminInbox() {
  const { data, error } = await supabase.from("admin_messages").select("id,member_id,sender_id,body,created_at,read_at,profiles!admin_messages_member_id_fkey(name,avatar_url)").order("created_at", { ascending: false }).limit(200);
  const target = root.querySelector("#admin-content");
  if (!target) return;
  if (error) return target.textContent = "Could not load the inbox.";
  const conversations = new Map();
  for (const message of data || []) if (!conversations.has(message.member_id)) conversations.set(message.member_id, message);
  target.innerHTML = `<h2>Member inbox</h2>${Array.from(conversations.values()).map((message) => `<div class="inbox-row" data-open-conversation="${message.member_id}">${avatar(message.profiles?.avatar_url, message.profiles?.name)}<div class="row-info"><strong>${escapeHtml(message.profiles?.name || "Member")}${!message.read_at && message.sender_id !== session.user.id ? " · New" : ""}</strong><small>${escapeHtml(message.body)}</small></div><small class="timestamp">${escapeHtml(formatTime(message.created_at))}</small></div>`).join("") || `<p class="muted">No messages from members yet.</p>`}
    <div id="admin-conversation">${activeConversation ? "Loading conversation…" : ""}</div>`;
  target.querySelectorAll("[data-open-conversation]").forEach((row) => row.onclick = async () => {
    activeConversation = row.dataset.openConversation;
    await showAdminConversation(activeConversation);
  });
  if (activeConversation) await showAdminConversation(activeConversation);
}

async function showAdminConversation(memberId) {
  const container = root.querySelector("#admin-conversation");
  if (!container) return;
  const { data, error } = await supabase.from("admin_messages").select("id,body,created_at,sender_id,profiles!admin_messages_sender_id_fkey(name)").eq("member_id", memberId).order("created_at", { ascending: true }).limit(200);
  if (error) return notify(error.message);
  container.innerHTML = `<h2>Conversation</h2><div class="chat-list">${(data || []).map((message) => `<div class="chat-message"><div class="bubble"><strong>${message.sender_id === session.user.id ? "Admin" : escapeHtml(message.profiles?.name || "Member")}</strong><p>${escapeHtml(message.body)}</p><small class="timestamp">${escapeHtml(formatTime(message.created_at))}</small></div></div>`).join("")}</div><form id="admin-reply" class="chat-compose"><input class="field" name="body" placeholder="Reply to this member…" maxlength="4000" required /><button class="button">Reply</button></form>`;
  await supabase.from("admin_messages").update({ read_at: new Date().toISOString() }).eq("member_id", memberId).neq("sender_id", session.user.id).is("read_at", null);
  container.querySelector("#admin-reply").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get("body") || "").trim();
    if (!body || body.length > 4000) return;
    const { error: replyError } = await supabase.from("admin_messages").insert({ member_id: memberId, sender_id: session.user.id, body });
    if (replyError) return notify(replyError.message);
    form.reset();
    showAdminConversation(memberId);
  };
}

function toggleTheme() {
  theme = theme === "light" ? "dark" : "light";
  localStorage.setItem("orbit-theme", theme);
  navigate(page);
}

async function start() {
  if (!config.supabaseUrl || !config.supabaseAnonKey || config.supabaseAnonKey.startsWith("YOUR_")) {
    document.body.classList.toggle("dark", theme === "dark");
    root.innerHTML = `<div class="auth-wrap"><section class="auth-card"><div class="brand"><span class="brand-mark">o</span> orbit</div><h1>Almost there.</h1><p class="muted">Connect a Supabase project to start the Freshers Community app. Follow the setup steps in the repository README.</p></section></div>`;
    return;
  }
  const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
  supabase = createClient(config.supabaseUrl, config.supabaseAnonKey);
  const { data: { session: existingSession } } = await supabase.auth.getSession();
  supabase.auth.onAuthStateChange((_event, nextSession) => { queueMicrotask(() => loadUser(nextSession)); });
  await loadUser(existingSession);
}

start().catch((error) => {
  console.error(error);
  notify("The app could not start. Refresh and try again.");
});
