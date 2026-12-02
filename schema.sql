create extension if not exists pgcrypto;

create table jugadores (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  edad int not null check (edad between 5 and 80),
  telefono text,
  correo text,
  posicion text,
  curp text not null unique,
  tutor text,
  foto_path text not null,
  acta_path text not null,
  curp_path text not null,
  acepto_aviso_at timestamptz not null default now(),
  creado_at timestamptz not null default now()
);

-- Lo que se debe: inscripción, mensualidad, uniformes, bandas, merch, otros
create table cargos (
  id serial primary key,
  jugador_id uuid not null references jugadores(id) on delete cascade,
  concepto text not null,
  total numeric(10,2) not null check (total > 0),
  creado_at timestamptz not null default now()
);

-- Lo que se ha pagado (un cargo puede tener varios abonos)
create table pagos (
  id serial primary key,
  cargo_id int not null references cargos(id) on delete cascade,
  monto numeric(10,2) not null check (monto > 0),
  metodo text not null,
  folio text not null unique,
  nota text,
  creado_at timestamptz not null default now()
);

-- Seguridad extra: nadie accede a las tablas desde la API pública de Supabase
alter table jugadores enable row level security;
alter table cargos enable row level security;
alter table pagos enable row level security;
